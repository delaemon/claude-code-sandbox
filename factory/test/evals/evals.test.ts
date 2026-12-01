import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decide, loadTasks, runEvals, type EvalRow } from '../../src/evals/runner.ts';
import { fsDeps, evaluateRole } from '../../src/evals/evaluate.ts';
import { fakeEngine, loadFixture } from '../../src/engines/fake.ts';

const REPO = join(import.meta.dirname, '..', '..', '..');
const EVALS = join(REPO, 'factory', 'evals');
const AGENTS = join(REPO, 'factory', 'agents');
const candidate = readFileSync(join(EVALS, 'fixtures', 'candidate-implementer.md'), 'utf8');

test('ships 3-5 tasks, each with a checker that FAILS on the untouched workspace', async () => {
  const tasks = loadTasks(EVALS);
  assert.ok(tasks.length >= 3 && tasks.length <= 5, `${tasks.length} tasks`);
  for (const t of tasks) {
    const ws = await fsDeps.prepare(t);
    try { assert.equal(await fsDeps.check(t, ws), false, `${t.id} checker passes with no change: it would bite nothing`); }
    finally { await fsDeps.cleanup(ws); }
  }
});

test('the fake tier really runs the checkers: baseline 2/3, candidate 3/3, and it is not an accept', async () => {
  const fake = fakeEngine(loadFixture(join(EVALS, 'fixtures', 'fake-eval.json')));
  const v = await evaluateRole('implementer', candidate, 'candidate.md', { evalsDir: EVALS, agentsDir: AGENTS, fake, real: null, models: [] });
  assert.equal(v.scores['fake:fake'].baseline.passed, 2);
  assert.equal(v.scores['fake:fake'].candidate.passed, 3);
  assert.equal(v.verdict, 'not_run');
  assert.match(v.reason, /real tier did not run/);
});

test('the workspace the agent sees holds no checker (rule 14)', async () => {
  const seen: string[] = [];
  const tasks = loadTasks(EVALS);
  const engine = { name: 'spy', run: async (r: any) => { const { readdirSync } = await import('node:fs'); seen.push(...readdirSync(r.cwd)); return { ok: true, text: '', model: 'm', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 0 }; } };
  await runEvals(tasks.slice(0, 1), [{ name: 'baseline', text: readFileSync(join(AGENTS, 'implementer.md'), 'utf8'), source: 'b' }], [{ name: 'fake', engine, models: ['m'] }], fsDeps);
  assert.ok(seen.length > 0);
  assert.ok(!seen.some((f) => /check|task\.json/.test(f)), seen.join(','));
});

const rows = (tier: 'fake' | 'real', model: string, base: boolean[], cand: boolean[], bc = 1, cc = 1): EvalRow[] => [
  ...base.map((pass, i) => ({ tier, model, arm: 'baseline' as const, task: `t${i}`, pass, costUsd: bc })),
  ...cand.map((pass, i) => ({ tier, model, arm: 'candidate' as const, task: `t${i}`, pass, costUsd: cc })),
];

test('decide: only the real tier can accept', () => {
  assert.equal(decide(rows('fake', 'fake', [false], [true])).verdict, 'not_run');
  assert.equal(decide(rows('real', 'm1', [true, false], [true, true])).verdict, 'accept');
});

test('decide: any regression on any model rejects; ties need >=10% lower cost', () => {
  assert.equal(decide([...rows('real', 'm1', [false], [true]), ...rows('real', 'm2', [true], [false])]).verdict, 'reject');
  assert.equal(decide(rows('real', 'm1', [true, true], [true, true], 1, 1)).verdict, 'reject');
  assert.equal(decide(rows('real', 'm1', [true, true], [true, true], 1, 0.8)).verdict, 'accept');
  assert.equal(decide(rows('real', 'm1', [true, true], [true, true], 1, 0.95)).verdict, 'reject');
  assert.equal(decide([...rows('real', 'm1', [true], [true]), { tier: 'real', model: 'm1', arm: 'candidate', task: 'extra', pass: true, costUsd: 0 }]).verdict, 'reject');
});

test('no tasks for a role is not_run, never an accept', async () => {
  const v = await evaluateRole('reviewer', candidate, 'c', { evalsDir: EVALS, agentsDir: AGENTS, fake: null, real: null, models: [] });
  assert.equal(v.verdict, 'not_run');
});
