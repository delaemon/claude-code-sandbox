/**
 * The order state machine.
 *
 *   pending --reserve--> reserved --pay--> paid --ship--> shipped
 *      |                    |
 *      +--cancel------------+--cancel--> cancelled
 *
 * shipped and cancelled are terminal. A cancel always carries a reason, and
 * the reason must make sense for the state it leaves.
 */

export const ORDER_STATES = ["pending", "reserved", "paid", "shipped", "cancelled"] as const;
export type OrderState = (typeof ORDER_STATES)[number];

export const CANCEL_REASONS = ["customer", "out_of_stock", "payment_failed"] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

const TRANSITIONS: Readonly<Record<OrderState, readonly OrderState[]>> = {
  pending: ["reserved", "cancelled"],
  reserved: ["paid", "cancelled"],
  paid: ["shipped"],
  shipped: [],
  cancelled: [],
};

const CANCEL_REASONS_FROM: Readonly<Partial<Record<OrderState, readonly CancelReason[]>>> = {
  pending: ["customer", "out_of_stock"],
  reserved: ["customer", "payment_failed"],
};

export function isOrderState(v: unknown): v is OrderState {
  return typeof v === "string" && (ORDER_STATES as readonly string[]).includes(v);
}

export function isCancelReason(v: unknown): v is CancelReason {
  return typeof v === "string" && (CANCEL_REASONS as readonly string[]).includes(v);
}

export function isTerminal(s: OrderState): boolean {
  return TRANSITIONS[s].length === 0;
}

export function canTransition(from: OrderState, to: OrderState): boolean {
  return TRANSITIONS[from].includes(to);
}

export interface Stateful {
  state: OrderState;
  cancelReason: CancelReason | null;
  version: number;
}

export type TransitionError = "illegal_transition" | "reason_required" | "reason_not_allowed";

export type TransitionResult<T> = { ok: true; value: T } | { ok: false; error: TransitionError; message: string };

/** Returns a new object; never mutates its input. */
export function transition<T extends Stateful>(order: T, to: OrderState, reason?: CancelReason | null): TransitionResult<T> {
  if (!canTransition(order.state, to)) {
    return { ok: false, error: "illegal_transition", message: `${order.state} -> ${to} is not allowed` };
  }
  if (to === "cancelled") {
    if (!reason) return { ok: false, error: "reason_required", message: "cancelling requires a reason" };
    if (!(CANCEL_REASONS_FROM[order.state] ?? []).includes(reason)) {
      return { ok: false, error: "reason_not_allowed", message: `cannot cancel a ${order.state} order for ${reason}` };
    }
  } else if (reason) {
    return { ok: false, error: "reason_not_allowed", message: `only a cancel carries a reason` };
  }
  return {
    ok: true,
    value: { ...order, state: to, cancelReason: to === "cancelled" ? (reason as CancelReason) : null, version: order.version + 1 },
  };
}
