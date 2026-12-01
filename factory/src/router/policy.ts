// Router policy: thresholds the router reads and learn.ts rewrites
// (decisions/policy.json). Pure: parsing and defaults only. Rule 16 asks for a
// router that can be read and edited — this file and policy.json are all of it.

export interface BucketPolicy { threshold: number; consumed: string[] }

export interface ChangelogEntry {
  ts: string; bucket: string; from: number; to: number; reason: string;
  evidence: { unneeded: number; needed: number; wrong_auto: number; ok_auto: number };
}

export interface Policy {
  version: 1;
  /** Ask when confidence (estimated P(auto is safe)) is below the bucket's threshold. */
  default_threshold: number;
  step: number;
  min_threshold: number;
  max_threshold: number;
  /** Resolved soft asks needed in a bucket before "mostly unneeded" can lower its threshold. */
  min_samples: number;
  /** wrong_auto resolutions needed before a bucket's threshold is raised. Safety is asymmetric. */
  min_samples_wrong_auto: number;
  /** Fraction of resolved soft asks that must be `unneeded` to ask less. */
  unneeded_ratio: number;
  base_confidence: number;
  penalties: {
    risk_medium: number; risk_high: number; touches_factory: number;
    extra_attempt: number; over_cost: number; novel: number;
  };
  cost_soft_usd: number;
  buckets: Record<string, BucketPolicy>;
  changelog: ChangelogEntry[];
}

export function defaultPolicy(askBelowConfidence = 0.55, budgetUsdPerRun = 5): Policy {
  return {
    version: 1,
    default_threshold: askBelowConfidence,
    step: 0.05,
    min_threshold: 0.05,
    max_threshold: 0.95,
    min_samples: 5,
    min_samples_wrong_auto: 1,
    unneeded_ratio: 0.8,
    base_confidence: 0.9,
    penalties: { risk_medium: 0.15, risk_high: 0.35, touches_factory: 0.1, extra_attempt: 0.05, over_cost: 0.1, novel: 0.15 },
    cost_soft_usd: budgetUsdPerRun / 2,
    buckets: {},
    changelog: [],
  };
}

export function parsePolicy(text: string | null, fallback: Policy): Policy {
  if (!text) return fallback;
  const p = JSON.parse(text);
  // Unknown or missing keys fall back to defaults field by field; a policy that
  // lost a penalty must not silently score everything as safe.
  return {
    ...fallback, ...p,
    penalties: { ...fallback.penalties, ...(p.penalties ?? {}) },
    buckets: p.buckets ?? {},
    changelog: Array.isArray(p.changelog) ? p.changelog : [],
  };
}

export function thresholdFor(policy: Policy, bucket: string): number {
  return policy.buckets[bucket]?.threshold ?? policy.default_threshold;
}
