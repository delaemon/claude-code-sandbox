// Router wiring: route(), then log the decision and emit `factory.route`.
// Pure apart from the injected append/ids/now.
import type { Spans } from '../graph/tracing.ts';
import type { Policy } from './policy.ts';
import type { RouteFeatures, RouteOptions, PastDecision, Choice } from './route.ts';
import { route } from './route.ts';

export interface Resolution { by: 'human' | 'outcome'; verdict: 'needed' | 'unneeded' | 'wrong_auto'; note: string }

export interface DecisionRecord {
  id: string; ts: string; run_id: string; task_id: string;
  choice: Choice; reason: string; confidence: number;
  features: RouteFeatures & { bucket: string; novelty: boolean; hard: boolean; threshold: number };
  resolution: Resolution | null;
}

export interface RouterDeps {
  policy: Policy; options: RouteOptions; history: PastDecision[];
  append: (line: string) => void; newId: () => string; now: () => string; spans: Spans;
}

export function makeRouter(d: RouterDeps) {
  return (features: RouteFeatures, ctx: { runId: string; taskId: string }) =>
    d.spans.span('factory.route', { 'factory.run_id': ctx.runId }, async (set) => {
      const r = route(features, d.policy, d.options, d.history);
      const rec: DecisionRecord = {
        id: d.newId(), ts: d.now(), run_id: ctx.runId, task_id: ctx.taskId,
        choice: r.choice, reason: r.reason, confidence: r.confidence,
        features: { ...features, bucket: r.bucket, novelty: r.novelty, hard: r.hard, threshold: r.threshold },
        resolution: null,
      };
      d.append(JSON.stringify(rec));
      d.history.push({ choice: rec.choice, features: rec.features });
      set({ 'factory.route.choice': r.choice, 'factory.route.reason': r.reason, 'factory.route.confidence': r.confidence,
        'factory.route.bucket': r.bucket, 'factory.decision_id': rec.id });
      return { id: rec.id, choice: r.choice, confidence: r.confidence, reason: r.reason };
    });
}

export function parseDecisions(text: string): DecisionRecord[] {
  return text.split('\n').filter((l) => l.trim()).flatMap((l) => {
    try { return [JSON.parse(l) as DecisionRecord]; } catch { return []; }
  });
}
