// Improvement-planner JSON -> GitHub issues labelled `factory`, deduplicated
// against open issues. Pure text; posting is injected (only `gh api` REST).
//
// Rule 10: issues are ranked by evidence and frequency, never by volume.
// Rule 11/12: an edit that changes a role or skill file is filed as a proposal
// that must pass the `eval` flow; its eval verdict (if already run) is shown.
import { createHash } from 'node:crypto';
import type { GhApi } from '../router/ask.ts';

export interface PlannedEdit {
  rank: number; title: string; kind: 'issue' | 'role' | 'skill' | 'new_role';
  frequency: number; evidence: string[]; proposal: string; target?: string;
  arms?: unknown;
  eval?: { verdict: string; reason: string; candidate?: string };
}

export interface IssueDraft { key: string; title: string; body: string; labels: string[] }

export const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const keyOf = (e: Pick<PlannedEdit, 'kind' | 'target' | 'title'>) =>
  createHash('sha256').update(`${e.kind}|${e.target ?? ''}|${normTitle(e.title)}`).digest('hex').slice(0, 12);

export function toIssues(edits: PlannedEdit[], runId: string): IssueDraft[] {
  return [...edits].sort((a, b) => a.rank - b.rank).map((e) => {
    const key = keyOf(e);
    const labels = ['factory'];
    if (e.kind !== 'issue') labels.push('needs-eval');
    if (e.eval?.verdict === 'reject' || e.eval?.verdict === 'not_run') labels.push('eval-rejected');
    const body = [
      `**Proposed by the improvement planner** (run \`${runId}\`, rank ${e.rank}, seen ${e.frequency}x).`,
      '',
      e.proposal,
      '',
      '### Evidence',
      ...e.evidence.map((x) => `- ${x}`),
      ...(e.kind !== 'issue' ? ['', `### Change to \`${e.target}\` (${e.kind})`,
        'This edits agent behaviour, so it is accepted only through the `eval` flow (baseline vs candidate, deterministic checker).',
        e.eval ? `Eval verdict: **${e.eval.verdict}**: ${e.eval.reason}` : 'Eval: not yet run.'] : []),
      ...(e.arms ? ['', '### A/B arms', '```json', JSON.stringify(e.arms, null, 2), '```'] : []),
      '',
      `<!-- factory-key:${key} -->`,
    ].join('\n');
    return { key, title: e.title, body, labels };
  });
}

export interface OpenIssue { number: number; title: string; body?: string | null }

/** Drop drafts whose hidden key or normalised title already exists among open issues. */
export function dedupe(drafts: IssueDraft[], open: OpenIssue[]): { create: IssueDraft[]; skipped: { draft: IssueDraft; existing: number }[] } {
  const create: IssueDraft[] = []; const skipped: { draft: IssueDraft; existing: number }[] = [];
  const seen = new Set<string>();
  for (const d of drafts) {
    const hit = open.find((o) => (o.body ?? '').includes(`factory-key:${d.key}`) || normTitle(o.title) === normTitle(d.title));
    if (hit) skipped.push({ draft: d, existing: hit.number });
    else if (!seen.has(d.key)) { seen.add(d.key); create.push(d); }
  }
  return { create, skipped };
}

export async function fileIssues(gh: GhApi, drafts: IssueDraft[], dryRun: boolean, print: (s: string) => void):
  Promise<{ ok: boolean; created: number[]; skipped: number[]; error?: string }> {
  let open: OpenIssue[] = [];
  const list = await gh(['api', 'repos/{owner}/{repo}/issues?state=open&labels=factory&per_page=100']);
  if (list.code === 0) {
    try { open = (JSON.parse(list.stdout) as any[]).filter((i) => !i.pull_request); } catch { /* treated as could-not-look below */ }
  } else if (!dryRun) {
    // Without the open list we cannot dedupe; refusing beats filing duplicates.
    return { ok: false, created: [], skipped: [], error: `could not list open issues: ${list.stderr.trim().slice(0, 200)}` };
  }
  const { create, skipped } = dedupe(drafts, open);
  for (const s of skipped) print(`skip: "${s.draft.title}" duplicates #${s.existing}`);
  const created: number[] = [];
  for (const d of create) {
    if (dryRun) { print(`[dry-run] create issue "${d.title}" labels=${d.labels.join(',')}\n${d.body}\n`); continue; }
    const args = ['api', '-X', 'POST', 'repos/{owner}/{repo}/issues', '-f', `title=${d.title}`, '-f', `body=${d.body}`,
      ...d.labels.flatMap((l) => ['-f', `labels[]=${l}`])];
    const r = await gh(args);
    if (r.code !== 0) return { ok: false, created, skipped: skipped.map((s) => s.existing), error: `create failed: ${r.stderr.trim().slice(0, 200)}` };
    try { created.push(JSON.parse(r.stdout).number); } catch { created.push(-1); }
  }
  return { ok: true, created, skipped: skipped.map((s) => s.existing) };
}
