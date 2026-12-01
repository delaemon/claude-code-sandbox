/**
 * Order operations. No HTTP here, and no clock of its own: `now` is passed in.
 */
import {
  isCancelReason, isOrderState, priceOrder, transition,
  type CancelReason, type OrderRequest, type OrderState, type PricingPolicy,
} from "../../../packages/core/src/index.ts";
import type { Order, OrderStore } from "./store.ts";

export function newOrder(id: string, req: OrderRequest, catalog: ReadonlyMap<string, number>, policy: PricingPolicy, now: number): Order {
  const priced = priceOrder(
    req.lines.map((l) => ({ sku: l.sku, quantity: l.quantity, unitPriceCents: catalog.get(l.sku) as number })),
    policy,
  );
  return {
    id, customerId: req.customerId, currency: req.currency, ...priced,
    state: "pending", cancelReason: null, version: 0, createdAtMs: now, updatedAtMs: now, history: [], transitionReplays: 0,
  };
}

export interface TransitionInput {
  from: OrderState;
  to: OrderState;
  reason: CancelReason | null;
  eventId: string;
  attempt: number;
}

export type TransitionOutcome =
  | { kind: "applied"; order: Order }
  | { kind: "replay"; order: Order }
  | { kind: "conflict"; order: Order }
  | { kind: "illegal"; order: Order; message: string }
  | { kind: "not_found" };

/**
 * Compare-and-set transition, idempotent per event.
 *
 * - The same eventId again (a redelivered message) changes nothing and says
 *   so: `replay`. This is what makes at-least-once delivery exactly-once in
 *   effect.
 * - A different event that expected a state the order has left: `conflict`.
 *   The caller lost a race (e.g. the customer cancelled first).
 */
export function applyTransition(store: OrderStore, id: string, input: TransitionInput, now: number): TransitionOutcome {
  const order = store.get(id);
  if (!order) return { kind: "not_found" };
  if (order.history.some((h) => h.eventId === input.eventId)) {
    order.transitionReplays += 1;
    store.put(order);
    return { kind: "replay", order };
  }
  if (order.state !== input.from) return { kind: "conflict", order };
  const r = transition(order, input.to, input.reason);
  if (!r.ok) return { kind: "illegal", order, message: r.message };
  const next: Order = {
    ...r.value,
    updatedAtMs: now,
    history: [...order.history, { from: order.state, to: input.to, reason: input.reason, eventId: input.eventId, attempt: input.attempt, atMs: now }],
  };
  store.put(next);
  return { kind: "applied", order: next };
}

/** Parse the internal transition body. Returns an error string or the input. */
export function parseTransitionInput(body: unknown): TransitionInput | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "body must be an object";
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!["from", "to", "reason", "eventId", "attempt"].includes(k)) return `unexpected field ${k}`;
  if (!isOrderState(b.from)) return "from must be an order state";
  if (!isOrderState(b.to)) return "to must be an order state";
  const reason = b.reason ?? null;
  if (reason !== null && !isCancelReason(reason)) return "reason must be a cancel reason or null";
  if (typeof b.eventId !== "string" || b.eventId.length === 0 || b.eventId.length > 128) return "eventId must be a 1-128 character string";
  if (typeof b.attempt !== "number" || !Number.isInteger(b.attempt) || b.attempt < 1) return "attempt must be an integer >= 1";
  return { from: b.from, to: b.to, reason, eventId: b.eventId, attempt: b.attempt };
}
