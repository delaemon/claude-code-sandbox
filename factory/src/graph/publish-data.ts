// Publish run data to the data branch (factory.config.json factory.dataBranch).
//
//   node factory/src/graph/publish-data.ts [--run <id>]... [--all] [--dry-run]
//   node factory/src/graph/publish-data.ts --pull      # bring decisions + policy down before a run
//
// Publishes: <runsDir>/<id>.jsonl -> runs/<id>.jsonl, the decision log (merged
// by id with what the branch already has; a resolved copy wins), policy.json,
// and flattened telemetry -> telemetry/flat/<session>/<file>.
//
// It builds the commit with git plumbing against a temporary index (the
// "temporary worktree" in its lightest form): nothing is checked out, the
// current branch and working tree are never touched, and nothing is ever
// committed to a PR branch. A push race is retried once from a fresh fetch.
import { existsSync, readdirSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Settings } from './config.ts';
import { runProcess, runShell } from '../engines/process.shell.ts';
import type { DecisionRecord } from '../router/decide.ts';
import { parseDecisions } from '../router/decide.ts';

export interface PublishOptions { runIds?: string[]; all?: boolean; dryRun: boolean; print: (s: string) => void; session?: string;
  /** Flow name, put in the commit subject as data(<flow>): so a session can ask "did improve run today?" with git log --grep. */
  label?: string }

/** Union of two decision logs by id; a resolved record beats an unresolved one. Order: first seen. */
export function mergeDecisions(a: DecisionRecord[], b: DecisionRecord[]): DecisionRecord[] {
  const byId = new Map<string, DecisionRecord>();
  for (const d of [...a, ...b]) {
    const prev = byId.get(d.id);
    if (!prev || (!prev.resolution && d.resolution)) byId.set(d.id, prev ? { ...prev, resolution: d.resolution } : d);
  }
  return [...byId.values()];
}

const git = (args: string[], cwd: string, env?: NodeJS.ProcessEnv) => runProcess('git', args, { cwd, env: env ? { ...process.env, ...env } : process.env });

async function remoteFile(root: string, branch: string, path: string): Promise<string | null> {
  const r = await git(['show', `origin/${branch}:${path}`], root);
  return r.code === 0 ? r.stdout : null;
}

export async function pullData(s: Settings, print: (x: string) => void): Promise<{ ok: boolean; error?: string }> {
  const f = await git(['fetch', '--quiet', 'origin', s.dataBranch], s.root);
  if (f.code !== 0) { print(`no ${s.dataBranch} branch yet; nothing to pull`); return { ok: true }; }
  const remoteDec = await remoteFile(s.root, s.dataBranch, 'decisions/decisions.jsonl');
  if (remoteDec !== null) {
    const local = existsSync(s.decisionsFile) ? parseDecisions(readFileSync(s.decisionsFile, 'utf8')) : [];
    const merged = mergeDecisions(parseDecisions(remoteDec), local);
    writeFileSync(s.decisionsFile, merged.map((d) => JSON.stringify(d)).join('\n') + (merged.length ? '\n' : ''));
    print(`decisions: ${merged.length} records`);
  }
  const remotePolicy = await remoteFile(s.root, s.dataBranch, 'decisions/policy.json');
  if (remotePolicy !== null) { writeFileSync(s.policyFile, remotePolicy); print('policy: pulled'); }
  return { ok: true };
}

export async function publishData(s: Settings, o: PublishOptions): Promise<{ ok: boolean; error?: string; commit?: string }> {
  // 1. Flatten telemetry when B's flattener is present (a missing one is reported, not fatal).
  const flattener = s.dataPaths.flattenCommand.split(/\s+/).find((t) => t.endsWith('.ts'));
  if (flattener && existsSync(join(s.root, flattener))) {
    const r = await runShell(s.dataPaths.flattenCommand, { cwd: s.root, timeoutMs: 300_000 });
    if (r.code !== 0) o.print(`flatten exited ${r.code}; publishing unflattened state`);
  } else o.print('telemetry flattener not present; skipping flatten');

  for (let attempt = 0; attempt < 2; attempt++) {
    const fetched = (await git(['fetch', '--quiet', 'origin', s.dataBranch], s.root)).code === 0;
    const parent = fetched ? (await git(['rev-parse', `origin/${s.dataBranch}`], s.root)).stdout.trim() : '';
    const files: [string, string][] = []; // [path in branch, content]
    const runIds = o.all && existsSync(s.runsDir) ? readdirSync(s.runsDir).filter((f) => f.endsWith('.jsonl')).map((f) => basename(f, '.jsonl')) : (o.runIds ?? []);
    for (const id of runIds) {
      const f = join(s.runsDir, `${id}.jsonl`);
      if (existsSync(f)) files.push([`runs/${id}.jsonl`, readFileSync(f, 'utf8')]);
    }
    const local = existsSync(s.decisionsFile) ? parseDecisions(readFileSync(s.decisionsFile, 'utf8')) : [];
    const remote = parent ? parseDecisions((await remoteFile(s.root, s.dataBranch, 'decisions/decisions.jsonl')) ?? '') : [];
    const merged = mergeDecisions(remote, local);
    if (merged.length) files.push(['decisions/decisions.jsonl', merged.map((d) => JSON.stringify(d)).join('\n') + '\n']);
    if (existsSync(s.policyFile)) files.push(['decisions/policy.json', readFileSync(s.policyFile, 'utf8')]);
    const session = o.session ?? process.env.CLAUDE_CODE_SESSION_ID ?? process.env.GITHUB_RUN_ID ?? 'local';
    if (existsSync(s.dataPaths.telemetryFlatDir)) {
      for (const f of readdirSync(s.dataPaths.telemetryFlatDir).filter((x) => x.endsWith('.jsonl'))) {
        files.push([`telemetry/flat/${session.replace(/[^\w.-]/g, '_')}/${f}`, readFileSync(join(s.dataPaths.telemetryFlatDir, f), 'utf8')]);
      }
    }
    if (o.dryRun) { for (const [p] of files) o.print(`[dry-run] ${s.dataBranch}: ${p}`); return { ok: true }; }

    const tmp = mkdtempSync(join(tmpdir(), 'sff-data-'));
    const env = { GIT_INDEX_FILE: join(tmp, 'index'), GIT_AUTHOR_NAME: 'sff-factory', GIT_AUTHOR_EMAIL: 'factory@users.noreply.github.com',
      GIT_COMMITTER_NAME: 'sff-factory', GIT_COMMITTER_EMAIL: 'factory@users.noreply.github.com' };
    try {
      const rt = await git(parent ? ['read-tree', parent] : ['read-tree', '--empty'], s.root, env);
      if (rt.code !== 0) return { ok: false, error: `read-tree: ${rt.stderr}` };
      for (const [p, content] of files) {
        const blob = join(tmp, 'blob');
        writeFileSync(blob, content);
        const h = await git(['hash-object', '-w', blob], s.root, env);
        if (h.code !== 0) return { ok: false, error: `hash-object: ${h.stderr}` };
        const u = await git(['update-index', '--add', '--cacheinfo', `100644,${h.stdout.trim()},${p}`], s.root, env);
        if (u.code !== 0) return { ok: false, error: `update-index ${p}: ${u.stderr}` };
      }
      const tree = (await git(['write-tree'], s.root, env)).stdout.trim();
      if (parent && (await git(['rev-parse', `${parent}^{tree}`], s.root)).stdout.trim() === tree) { o.print(`${s.dataBranch}: nothing new`); return { ok: true }; }
      const c = await git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `data${o.label ? `(${o.label})` : ''}: ${runIds.join(', ') || 'sync'}`], s.root, env);
      if (c.code !== 0) return { ok: false, error: `commit-tree: ${c.stderr}` };
      const commit = c.stdout.trim();
      const p = await git(['push', '--quiet', 'origin', `${commit}:refs/heads/${s.dataBranch}`], s.root);
      if (p.code === 0) { o.print(`${s.dataBranch}: ${commit.slice(0, 10)} (${files.length} files)`); return { ok: true, commit }; }
      if (attempt === 1) return { ok: false, error: `push: ${p.stderr.trim().slice(0, 300)}` };
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
  return { ok: false, error: 'unreachable' };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { parseArgs } = await import('node:util');
  const { loadSettings } = await import('./config.ts');
  const { values } = parseArgs({ options: { run: { type: 'string', multiple: true }, all: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, pull: { type: 'boolean' }, config: { type: 'string' } } });
  const s = loadSettings(process.cwd(), values.config);
  const print = (x: string) => process.stdout.write(x + '\n');
  const r = values.pull ? await pullData(s, print) : await publishData(s, { runIds: values.run, all: values.all, dryRun: !!values['dry-run'], print });
  if (!r.ok) process.stderr.write(`publish-data: ${r.error}\n`);
  process.exit(r.ok ? 0 : 1);
}
