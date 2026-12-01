import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { mergeDecisions, publishData, pullData } from '../../src/graph/publish-data.ts';
import { loadSettings } from '../../src/graph/config.ts';
import { verdictComment } from '../../src/graph/github.ts';
import { extractJson } from '../../src/graph/verdict.ts';
import { readFileSync } from 'node:fs';

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const d = (id: string, resolution: object | null = null) => ({ id, ts: 't', run_id: 'r', task_id: 'issue-1', choice: 'ask', reason: 'x', confidence: 0, features: {}, resolution }) as any;

test('mergeDecisions: union by id, first-seen order, a resolved copy wins', () => {
  const m = mergeDecisions([d('a'), d('b')], [d('b', { verdict: 'unneeded' }), d('c')]);
  assert.deepEqual(m.map((x) => x.id), ['a', 'b', 'c']);
  assert.equal(m[1].resolution?.verdict, 'unneeded');
  assert.equal(mergeDecisions([d('a', { verdict: 'needed' })], [d('a')])[0].resolution?.verdict, 'needed');
});

test('publishData commits run data to the data branch without touching the checkout', async () => {
  const remote = mkdtempSync(join(tmpdir(), 'sff-remote-'));
  git(remote, 'init', '-q', '--bare');
  const dir = mkdtempSync(join(tmpdir(), 'sff-pub-'));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'factory.config.json'), JSON.stringify({ telemetry: { flatDir: 'flat' }, factory: { flattenCommand: 'node missing.ts' } }));
  writeFileSync(join(dir, '.gitignore'), '.factory/\ndecisions/\nflat/\n');
  git(dir, 'add', '-A'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  git(dir, 'remote', 'add', 'origin', remote);
  mkdirSync(join(dir, '.factory', 'runs'), { recursive: true });
  writeFileSync(join(dir, '.factory', 'runs', 'run1.jsonl'), '{"type":"run_start"}\n');
  mkdirSync(join(dir, 'decisions'));
  writeFileSync(join(dir, 'decisions', 'decisions.jsonl'), JSON.stringify(d('a')) + '\n');
  mkdirSync(join(dir, 'flat'));
  writeFileSync(join(dir, 'flat', 'spans.jsonl'), '{}\n');
  const s = loadSettings(dir);
  const head = git(dir, 'rev-parse', 'HEAD');

  const r = await publishData(s, { runIds: ['run1'], dryRun: false, print: () => {}, session: 'sess' });
  assert.equal(r.ok, true, r.error);
  const tree = git(dir, 'ls-tree', '-r', '--name-only', `${r.commit}`).split('\n');
  assert.deepEqual(tree.sort(), ['decisions/decisions.jsonl', 'runs/run1.jsonl', 'telemetry/flat/sess/spans.jsonl']);
  assert.equal(git(remote, 'rev-parse', 'factory-data'), r.commit);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head, 'current branch not moved');
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(git(dir, 'status', '--porcelain'), '');

  // A second session resolved `a` remotely and added `b`; the next publish keeps both.
  writeFileSync(join(dir, 'decisions', 'decisions.jsonl'), [d('a'), d('b')].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const r2 = await publishData(s, { runIds: [], dryRun: false, print: () => {}, session: 'sess' });
  assert.equal(r2.ok, true, r2.error);
  assert.equal(git(dir, 'rev-parse', `${r2.commit}^`), r.commit, 'appends to the branch history');
  const again = await publishData(s, { runIds: [], dryRun: false, print: () => {}, session: 'sess' });
  assert.equal(again.commit, undefined, 'nothing new, no empty commit');

  // --pull merges the data branch log back into a fresh checkout's empty one.
  writeFileSync(join(dir, 'decisions', 'decisions.jsonl'), '');
  await pullData(s, () => {});
  assert.equal(readFileSync(join(dir, 'decisions', 'decisions.jsonl'), 'utf8').trim().split('\n').length, 2);
});

test('sff-verdict comment carries a machine-readable block with the agreed fields', () => {
  const body = verdictComment({ verdict: 'approve', risk: 'low', run_id: 'r1', engine: 'fake', findings_count: 0 }, 'sum');
  const m = body.match(/```sff-verdict\n([\s\S]*?)\n```/);
  assert.ok(m, 'fenced block with info string sff-verdict');
  const v = JSON.parse(m![1]);
  for (const k of ['verdict', 'risk', 'run_id', 'engine', 'findings_count']) assert.ok(k in v, k);
  assert.match(body, /NOT a real review/, 'a fake verdict says so');
  assert.equal(extractJson(body)?.verdict, 'approve');
});
