import { canonicalJson } from "./canonical.ts";
import type { Clock } from "./types.ts";

/**
 * Idempotency-Key handling.
 *
 * The first request with a key reserves it (in progress). Completing stores
 * the response; a later request with the same key and the same body gets that
 * response back. The same key with a different body is a client bug and is
 * refused rather than silently answered with someone else's order.
 */

export type IdempotencyOutcome<R> =
  | { kind: "new" }
  | { kind: "replay"; response: R }
  | { kind: "mismatch" }
  | { kind: "in_progress" };

interface Entry<R> {
  fingerprint: string;
  response: R | null;
  expiresAt: number;
}

export const KEY_RULES = { minLength: 1, maxLength: 255 } as const;

/** null when valid, otherwise a reason. Printable ASCII only. */
export function checkIdempotencyKey(key: string | undefined): string | null {
  if (key === undefined || key.length < KEY_RULES.minLength) return "Idempotency-Key header is required";
  if (key.length > KEY_RULES.maxLength) return `Idempotency-Key must be at most ${KEY_RULES.maxLength} characters`;
  if (!/^[\x21-\x7e]+$/.test(key)) return "Idempotency-Key must be printable ASCII without spaces";
  return null;
}

export function fingerprint(body: unknown): string {
  return canonicalJson(body);
}

export class IdempotencyLedger<R> {
  readonly #entries = new Map<string, Entry<R>>();
  readonly #clock: Clock;
  readonly #ttlMs: number;

  constructor(opts: { clock: Clock; ttlMs: number }) {
    this.#clock = opts.clock;
    this.#ttlMs = opts.ttlMs;
  }

  begin(key: string, fp: string): IdempotencyOutcome<R> {
    const now = this.#clock();
    const entry = this.#entries.get(key);
    if (entry && entry.expiresAt > now) {
      if (entry.fingerprint !== fp) return { kind: "mismatch" };
      if (entry.response === null) return { kind: "in_progress" };
      return { kind: "replay", response: entry.response };
    }
    this.#entries.set(key, { fingerprint: fp, response: null, expiresAt: now + this.#ttlMs });
    return { kind: "new" };
  }

  complete(key: string, response: R): void {
    const entry = this.#entries.get(key);
    if (!entry) throw new Error(`complete() for a key never begun: ${key}`);
    entry.response = response;
    entry.expiresAt = this.#clock() + this.#ttlMs;
  }

  /** Forget a key whose request failed, so the client may retry with it. */
  abort(key: string): void {
    this.#entries.delete(key);
  }

  /** Drop expired entries. Returns how many were removed. */
  sweep(): number {
    const now = this.#clock();
    let n = 0;
    for (const [k, e] of this.#entries) {
      if (e.expiresAt <= now) {
        this.#entries.delete(k);
        n++;
      }
    }
    return n;
  }

  get size(): number {
    return this.#entries.size;
  }
}
