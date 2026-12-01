// Asking a human = a GitHub comment with a concise question and options, plus
// the `needs-human` label. Only `gh api` REST is available in the factory's
// environments, so that is all this uses. The text is pure; posting is injected.
import type { DecisionRecord } from './decide.ts';

export const NEEDS_HUMAN = 'needs-human';

export function askBody(d: Pick<DecisionRecord, 'id' | 'reason' | 'confidence' | 'features' | 'run_id'>, summary: string): string {
  const f = d.features;
  return [
    `**The factory needs a decision** (run \`${d.run_id}\`).`,
    '',
    summary,
    '',
    `Why it is asking: \`${d.reason}\` (risk ${f.risk}, reviewer ${f.reviewer_verdict}/${f.reviewer_risk}, ` +
      `gate failures ${f.gate_failures}, attempts ${f.attempts}, cost $${f.cost_usd}${f.touches_factory ? ', touches the factory' : ''}).`,
    '',
    'Reply with one of:',
    '- `/factory go`: proceed; this did not need you',
    '- `/factory needed`: right to ask; I will handle it',
    '- `/factory wrong`: an earlier automatic decision here was wrong',
    '',
    `<!-- factory-decision:${d.id} -->`,
  ].join('\n');
}

export type GhApi = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

export async function postAsk(gh: GhApi, issueOrPr: number, body: string, dryRun: boolean, print: (s: string) => void): Promise<{ ok: boolean; error?: string }> {
  const calls = [
    ['api', '-X', 'POST', `repos/{owner}/{repo}/issues/${issueOrPr}/comments`, '-f', `body=${body}`],
    ['api', '-X', 'POST', `repos/{owner}/{repo}/issues/${issueOrPr}/labels`, '-f', `labels[]=${NEEDS_HUMAN}`],
  ];
  if (dryRun) { for (const c of calls) print(`[dry-run] gh ${c.slice(0, 4).join(' ')}`); print(body); return { ok: true }; }
  for (const c of calls) {
    const r = await gh(c);
    if (r.code !== 0) return { ok: false, error: `gh ${c[3]} exited ${r.code}: ${r.stderr.trim().slice(0, 300)}` };
  }
  return { ok: true };
}
