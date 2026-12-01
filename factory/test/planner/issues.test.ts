import test from 'node:test';
import assert from 'node:assert/strict';
import { toIssues, dedupe, fileIssues, keyOf, type PlannedEdit } from '../../src/planner/issues.ts';

const edits: PlannedEdit[] = [
  { rank: 2, title: 'Add a quantity gate', kind: 'issue', frequency: 2, evidence: ['run a'], proposal: 'p2' },
  { rank: 1, title: 'Implementer re-checks edge cases', kind: 'role', frequency: 3, evidence: ['run b'], proposal: 'p1',
    target: 'factory/agents/implementer.md', eval: { verdict: 'not_run', reason: 'no credential' } },
];

test('issues are ordered by rank, labelled factory, and role edits need eval', () => {
  const is = toIssues(edits, 'run1');
  assert.deepEqual(is.map((i) => i.title), ['Implementer re-checks edge cases', 'Add a quantity gate']);
  assert.deepEqual(is[0].labels, ['factory', 'needs-eval', 'eval-rejected']);
  assert.deepEqual(is[1].labels, ['factory']);
  assert.match(is[0].body, /Eval verdict: \*\*not_run\*\*/);
  assert.match(is[0].body, new RegExp(`factory-key:${keyOf(edits[1])}`));
});

test('dedupe by hidden key or by normalised title; duplicates within a batch collapse', () => {
  const is = toIssues(edits, 'run1');
  const open = [{ number: 5, title: 'something else', body: `x <!-- factory-key:${is[0].key} -->` }, { number: 6, title: 'ADD a quantity gate!' }];
  const r = dedupe(is, open);
  assert.equal(r.create.length, 0);
  assert.deepEqual(r.skipped.map((s) => s.existing), [5, 6]);
  assert.equal(dedupe([...is, ...is], []).create.length, 2);
});

test('fileIssues posts only new issues with their labels', async () => {
  const calls: string[][] = [];
  const gh = async (args: string[]) => {
    calls.push(args);
    if (args.includes('-X')) return { code: 0, stdout: JSON.stringify({ number: 77 }), stderr: '' };
    return { code: 0, stdout: JSON.stringify([{ number: 6, title: 'Add a quantity gate' }, { number: 9, title: 'Add a quantity gate', pull_request: {} }]), stderr: '' };
  };
  const r = await fileIssues(gh, toIssues(edits, 'r'), false, () => {});
  assert.deepEqual(r, { ok: true, created: [77], skipped: [6] });
  const post = calls.find((c) => c.includes('POST'))!;
  assert.ok(post.includes('title=Implementer re-checks edge cases'));
  assert.ok(post.includes('labels[]=needs-eval'));
});

test('fileIssues refuses to file when it cannot list open issues (no blind duplicates)', async () => {
  const gh = async () => ({ code: 1, stdout: '', stderr: 'HTTP 403' });
  const r = await fileIssues(gh, toIssues(edits, 'r'), false, () => {});
  assert.equal(r.ok, false);
  assert.match(r.error!, /could not list/);
});

test('dry-run writes nothing', async () => {
  const calls: string[][] = [];
  const out: string[] = [];
  const gh = async (args: string[]) => { calls.push(args); return { code: 0, stdout: '[]', stderr: '' }; };
  const r = await fileIssues(gh, toIssues(edits, 'r'), true, (s) => out.push(s));
  assert.equal(r.ok, true);
  assert.ok(calls.every((c) => !c.includes('POST')));
  assert.equal(out.filter((s) => s.startsWith('[dry-run] create issue')).length, 2);
});
