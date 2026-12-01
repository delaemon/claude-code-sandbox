// Recompute per-bucket ask thresholds from resolved decisions.
//
//   node factory/src/router/learn.ts [--dry-run]
//
// - `wrong_auto` in a bucket (>= min_samples_wrong_auto) => ask MORE: threshold +step.
// - resolved soft asks in a bucket >= min_samples and mostly `unneeded`
//   (>= unneeded_ratio) => ask LESS: threshold -step.
// - Never more than one step per bucket per run; decisions that justified a
//   move are recorded as consumed so the same evidence never moves it twice.
// - Hard asks (failed work, guards) are ignored: no threshold can change them.
// Every move writes a changelog entry saying why (rule 16: readable, editable).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ChangelogEntry, Policy } from './policy.ts';
import { thresholdFor } from './policy.ts';
import type { DecisionRecord } from './decide.ts';

const round = (x: number) => Math.round(x * 1000) / 1000;

export function learn(policy: Policy, decisions: DecisionRecord[], nowIso: string): { policy: Policy; changes: ChangelogEntry[] } {
  const next: Policy = structuredClone(policy);
  const changes: ChangelogEntry[] = [];
  const byBucket = new Map<string, DecisionRecord[]>();
  for (const d of decisions) {
    if (!d.resolution || !d.features?.bucket) continue;
    if (next.buckets[d.features.bucket]?.consumed.includes(d.id)) continue;
    const list = byBucket.get(d.features.bucket) ?? [];
    list.push(d); byBucket.set(d.features.bucket, list);
  }
  for (const [bucket, ds] of [...byBucket.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const ev = { unneeded: 0, needed: 0, wrong_auto: 0, ok_auto: 0 };
    for (const d of ds) {
      const v = d.resolution!.verdict;
      if (d.choice === 'auto') { if (v === 'wrong_auto') ev.wrong_auto++; else ev.ok_auto++; }
      else if (!d.features.hard) { if (v === 'unneeded') ev.unneeded++; else if (v === 'needed') ev.needed++; }
    }
    const from = thresholdFor(next, bucket);
    let to = from; let reason = '';
    const asks = ev.unneeded + ev.needed;
    if (ev.wrong_auto >= next.min_samples_wrong_auto) {
      to = Math.min(next.max_threshold, round(from + next.step));
      reason = `${ev.wrong_auto} automatic decision(s) resolved wrong_auto: ask more in ${bucket}`;
    } else if (asks >= next.min_samples && ev.unneeded / asks >= next.unneeded_ratio) {
      to = Math.max(next.min_threshold, round(from - next.step));
      reason = `${ev.unneeded}/${asks} asks resolved unneeded (>= ${next.unneeded_ratio}): ask less in ${bucket}`;
    }
    if (to === from) continue;
    const prev = next.buckets[bucket]?.consumed ?? [];
    next.buckets[bucket] = { threshold: to, consumed: [...prev, ...ds.map((d) => d.id)] };
    const entry: ChangelogEntry = { ts: nowIso, bucket, from, to, reason, evidence: ev };
    next.changelog.push(entry);
    changes.push(entry);
  }
  return { policy: next, changes };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { loadSettings } = await import('../graph/config.ts');
  const { parsePolicy, defaultPolicy } = await import('./policy.ts');
  const { parseDecisions } = await import('./decide.ts');
  const { isoNow } = await import('./clock.shell.ts');
  const s = loadSettings(process.cwd());
  const base = defaultPolicy(s.askBelowConfidence, s.budgetUsdPerRun);
  const policy = parsePolicy(existsSync(s.policyFile) ? readFileSync(s.policyFile, 'utf8') : null, base);
  const decisions = existsSync(s.decisionsFile) ? parseDecisions(readFileSync(s.decisionsFile, 'utf8')) : [];
  const { policy: out, changes } = learn(policy, decisions, isoNow());
  for (const c of changes) process.stdout.write(`${c.bucket}: ${c.from} -> ${c.to} (${c.reason})\n`);
  if (!changes.length) process.stdout.write(`no threshold moved (${decisions.filter((d) => d.resolution).length} resolved decisions)\n`);
  if (!process.argv.includes('--dry-run')) writeFileSync(s.policyFile, JSON.stringify(out, null, 2) + '\n');
}
