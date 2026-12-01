import type { Rng } from "./types.ts";

/**
 * Retry schedule, computed from the attempt number alone. No timers here: the
 * caller decides when "later" is.
 */
export interface BackoffPolicy {
  baseMs: number;
  factor: number;
  maxMs: number;
  /** "full": uniform in [0, delay). Needs an rng. */
  jitter: "none" | "full";
}

export const DEFAULT_BACKOFF: BackoffPolicy = { baseMs: 100, factor: 2, maxMs: 10_000, jitter: "none" };

/** Delay before retry number `attempt` (1 = the first retry). */
export function backoffMs(attempt: number, policy: BackoffPolicy, rng?: Rng): number {
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError(`attempt must be an integer >= 1, got ${attempt}`);
  const raw = policy.baseMs * Math.pow(policy.factor, attempt - 1);
  const capped = Math.min(policy.maxMs, raw);
  if (policy.jitter === "none") return Math.floor(capped);
  if (!rng) throw new Error("full jitter needs an rng");
  return Math.floor(rng() * capped);
}

/** True once a message has been delivered `maxAttempts` times without success. */
export function shouldDeadLetter(attempts: number, maxAttempts: number): boolean {
  return attempts >= maxAttempts;
}
