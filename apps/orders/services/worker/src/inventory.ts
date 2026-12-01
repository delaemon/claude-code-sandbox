/**
 * In-memory stock, all-or-nothing reservations, idempotent per order: reserving
 * the same order twice (a redelivered message) holds stock once.
 *
 * Process-local. A restarted worker starts from the configured stock again;
 * the API's compare-and-set transition is what keeps a redelivery from
 * changing an order twice, not this.
 */
export type ReserveResult = "reserved" | "out_of_stock";

export const DEFAULT_STOCK: Readonly<Record<string, number>> = {
  WIDGET: 1_000_000,
  GADGET: 1_000_000,
  GIZMO: 1_000_000,
  DOOHICKEY: 1_000_000,
  "RARE-ITEM": 0,
};

export class Inventory {
  readonly #stock: Map<string, number>;
  readonly #held = new Map<string, Array<{ sku: string; quantity: number }>>();

  constructor(stock: Readonly<Record<string, number>>) {
    this.#stock = new Map(Object.entries(stock));
  }

  available(sku: string): number {
    return this.#stock.get(sku) ?? 0;
  }

  reserve(orderId: string, lines: ReadonlyArray<{ sku: string; quantity: number }>): ReserveResult {
    if (this.#held.has(orderId)) return "reserved";
    if (lines.some((l) => this.available(l.sku) < l.quantity)) return "out_of_stock";
    for (const l of lines) this.#stock.set(l.sku, this.available(l.sku) - l.quantity);
    this.#held.set(orderId, lines.map((l) => ({ ...l })));
    return "reserved";
  }

  /** Give back an order's stock. False if it held none. */
  release(orderId: string): boolean {
    const held = this.#held.get(orderId);
    if (!held) return false;
    for (const l of held) this.#stock.set(l.sku, this.available(l.sku) + l.quantity);
    this.#held.delete(orderId);
    return true;
  }
}
