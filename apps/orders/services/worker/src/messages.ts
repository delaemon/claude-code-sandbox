/**
 * The worker's reading of an order.created message. It checks only what it
 * uses, the way a real consumer does; contracts/message.order-created.json is
 * the shared truth both this and the API are tested against.
 */
export interface OrderCreated {
  orderId: string;
  lines: Array<{ sku: string; quantity: number }>;
}

export function decodeOrderCreated(payload: unknown): OrderCreated | null {
  if (typeof payload !== "object" || payload === null) return null;
  const p = payload as Record<string, unknown>;
  if (p.type !== "order.created" || typeof p.orderId !== "string" || p.orderId.length === 0) return null;
  if (!Array.isArray(p.lines) || p.lines.length === 0) return null;
  const lines: OrderCreated["lines"] = [];
  for (const l of p.lines) {
    if (typeof l !== "object" || l === null) return null;
    const { sku, quantity } = l as Record<string, unknown>;
    if (typeof sku !== "string" || typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1) return null;
    lines.push({ sku, quantity });
  }
  return { orderId: p.orderId, lines };
}
