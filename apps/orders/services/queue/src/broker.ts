/**
 * The broker's logic, with no I/O and an injected clock.
 *
 * At-least-once delivery: a leased message is invisible until its lease
 * expires, then becomes deliverable again with its attempt count kept. A
 * consumer must ack to remove it. After `maxAttempts` deliveries that ended in
 * a nack or an expired lease, the message is dead-lettered.
 *
 * Expiry is evaluated lazily on every call ("sweep"), so there are no timers.
 */
import { DEFAULT_BACKOFF, backoffMs, shouldDeadLetter, type BackoffPolicy, type Clock } from "../../../packages/core/src/index.ts";

export interface StoredMessage {
  id: string;
  topic: string;
  payload: unknown;
  headers: Record<string, string>;
  /** Deliveries so far. */
  attempts: number;
  publishedAt: number;
  visibleAt: number;
  leaseId: string | null;
  deadLetterReason: "max_attempts" | "rejected" | null;
}

export interface Delivery {
  leaseId: string;
  id: string;
  topic: string;
  payload: unknown;
  headers: Record<string, string>;
  attempt: number;
  leaseExpiresAt: number;
}

export interface BrokerOptions {
  clock: Clock;
  newId: () => string;
  maxAttempts?: number;
  backoff?: BackoffPolicy;
  defaultVisibilityMs?: number;
}

export interface TopicStats {
  ready: number;
  delayed: number;
  inflight: number;
  deadLettered: number;
  published: number;
  acked: number;
}

export type AckResult = "acked" | "unknown_lease";
export type NackResult = "requeued" | "dead_lettered" | "unknown_lease";

export class Broker {
  readonly maxAttempts: number;
  readonly defaultVisibilityMs: number;
  readonly #clock: Clock;
  readonly #newId: () => string;
  readonly #backoff: BackoffPolicy;
  readonly #live = new Map<string, StoredMessage>(); // id -> message, publish order
  readonly #byLease = new Map<string, string>(); // leaseId -> message id
  readonly #dead = new Map<string, StoredMessage[]>(); // topic -> messages
  readonly #counters = new Map<string, { published: number; acked: number }>();

  constructor(opts: BrokerOptions) {
    this.#clock = opts.clock;
    this.#newId = opts.newId;
    this.maxAttempts = opts.maxAttempts ?? 5;
    this.#backoff = opts.backoff ?? DEFAULT_BACKOFF;
    this.defaultVisibilityMs = opts.defaultVisibilityMs ?? 30_000;
  }

  #count(topic: string) {
    let c = this.#counters.get(topic);
    if (!c) this.#counters.set(topic, (c = { published: 0, acked: 0 }));
    return c;
  }

  #deadLetter(m: StoredMessage, reason: "max_attempts" | "rejected"): void {
    this.#live.delete(m.id);
    if (m.leaseId) this.#byLease.delete(m.leaseId);
    m.leaseId = null;
    m.deadLetterReason = reason;
    const list = this.#dead.get(m.topic) ?? [];
    list.push(m);
    this.#dead.set(m.topic, list);
  }

  /** Expire leases whose visibility timeout has passed. */
  #sweep(now: number): void {
    for (const m of [...this.#live.values()]) {
      if (m.leaseId !== null && m.visibleAt <= now) {
        this.#byLease.delete(m.leaseId);
        m.leaseId = null;
        if (shouldDeadLetter(m.attempts, this.maxAttempts)) this.#deadLetter(m, "max_attempts");
      }
    }
  }

  publish(topic: string, payload: unknown, headers: Record<string, string> = {}): StoredMessage {
    const now = this.#clock();
    const m: StoredMessage = {
      id: this.#newId(), topic, payload, headers, attempts: 0, publishedAt: now, visibleAt: now, leaseId: null, deadLetterReason: null,
    };
    this.#live.set(m.id, m);
    this.#count(topic).published++;
    return m;
  }

  lease(topic: string, opts: { max?: number; visibilityMs?: number } = {}): Delivery[] {
    const now = this.#clock();
    this.#sweep(now);
    const max = opts.max ?? 1;
    const visibilityMs = opts.visibilityMs ?? this.defaultVisibilityMs;
    const out: Delivery[] = [];
    for (const m of this.#live.values()) {
      if (out.length >= max) break;
      if (m.topic !== topic || m.leaseId !== null || m.visibleAt > now) continue;
      m.attempts += 1;
      m.leaseId = this.#newId();
      m.visibleAt = now + visibilityMs;
      this.#byLease.set(m.leaseId, m.id);
      out.push({
        leaseId: m.leaseId, id: m.id, topic: m.topic, payload: m.payload, headers: m.headers,
        attempt: m.attempts, leaseExpiresAt: m.visibleAt,
      });
    }
    return out;
  }

  #leased(leaseId: string): StoredMessage | undefined {
    this.#sweep(this.#clock());
    const id = this.#byLease.get(leaseId);
    return id === undefined ? undefined : this.#live.get(id);
  }

  /** An expired or superseded lease cannot ack: someone else may hold the message now. */
  ack(leaseId: string): AckResult {
    const m = this.#leased(leaseId);
    if (!m) return "unknown_lease";
    this.#byLease.delete(leaseId);
    this.#live.delete(m.id);
    this.#count(m.topic).acked++;
    return "acked";
  }

  /**
   * Give a message back. It becomes visible again after the backoff for its
   * attempt number, or is dead-lettered once it has used up its attempts.
   * `reject` dead-letters at once: for a message that can never succeed.
   */
  nack(leaseId: string, opts: { delayMs?: number; reject?: boolean } = {}): NackResult {
    const m = this.#leased(leaseId);
    if (!m) return "unknown_lease";
    if (opts.reject) {
      this.#deadLetter(m, "rejected");
      return "dead_lettered";
    }
    if (shouldDeadLetter(m.attempts, this.maxAttempts)) {
      this.#deadLetter(m, "max_attempts");
      return "dead_lettered";
    }
    this.#byLease.delete(leaseId);
    m.leaseId = null;
    m.visibleAt = this.#clock() + (opts.delayMs ?? backoffMs(m.attempts, this.#backoff));
    return "requeued";
  }

  deadLetters(topic: string): StoredMessage[] {
    this.#sweep(this.#clock());
    return [...(this.#dead.get(topic) ?? [])];
  }

  stats(topic: string): TopicStats {
    const now = this.#clock();
    this.#sweep(now);
    const s: TopicStats = { ready: 0, delayed: 0, inflight: 0, deadLettered: (this.#dead.get(topic) ?? []).length, ...this.#count(topic) };
    for (const m of this.#live.values()) {
      if (m.topic !== topic) continue;
      if (m.leaseId !== null) s.inflight++;
      else if (m.visibleAt > now) s.delayed++;
      else s.ready++;
    }
    return s;
  }
}
