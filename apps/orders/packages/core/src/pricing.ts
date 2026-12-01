/**
 * Pricing in integer cents. No floating point ever reaches a stored amount.
 *
 * Quantity discounts are MARGINAL: units 1-9 at full price, units 10-49 at the
 * first tier, and so on, like income-tax brackets. Whole-quantity tiers (every
 * unit at the best tier reached) make buying one more unit cheaper at each
 * boundary -- 49 units at 5% off cost more than 50 at 10% off. The property
 * test "net line total never decreases as quantity grows" exists for that.
 */

export interface DiscountTier {
  /** First unit (1-based) this tier's rate applies to. */
  minQuantity: number;
  /** Discount in basis points (1/100 of a percent). */
  bps: number;
}

export interface PricingPolicy {
  tiers: readonly DiscountTier[];
  /** Tax rate in basis points, applied to the discounted amount. */
  taxBps: number;
}

export const DEFAULT_POLICY: PricingPolicy = {
  tiers: [
    { minQuantity: 10, bps: 500 },
    { minQuantity: 50, bps: 1000 },
    { minQuantity: 100, bps: 1500 },
  ],
  taxBps: 825,
};

export interface LineInput {
  sku: string;
  quantity: number;
  unitPriceCents: number;
}

export interface PricedLine extends LineInput {
  grossCents: number;
  discountCents: number;
  netCents: number;
}

export interface PricedOrder {
  lines: PricedLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
}

/** round(numerator / denominator), halves rounded up. Non-negative integers only. */
export function roundHalfUp(numerator: number, denominator: number): number {
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}

export function lineDiscountCents(quantity: number, unitPriceCents: number, tiers: readonly DiscountTier[]): number {
  const sorted = [...tiers].sort((a, b) => a.minQuantity - b.minQuantity);
  // Sum of (units in band x band rate), so a single floor at the end.
  let weightedBps = 0;
  for (let i = 0; i < sorted.length; i++) {
    const tier = sorted[i] as DiscountTier;
    const next = sorted[i + 1];
    const lo = tier.minQuantity;
    const hi = next ? next.minQuantity : Number.POSITIVE_INFINITY;
    const units = Math.max(0, Math.min(quantity, hi - 1) - lo + 1);
    weightedBps += units * tier.bps;
  }
  return Math.floor((weightedBps * unitPriceCents) / 10000);
}

export function priceLine(line: LineInput, policy: PricingPolicy): PricedLine {
  const grossCents = line.quantity * line.unitPriceCents;
  const discountCents = lineDiscountCents(line.quantity, line.unitPriceCents, policy.tiers);
  return { ...line, grossCents, discountCents, netCents: grossCents - discountCents };
}

export function taxCents(taxableCents: number, taxBps: number): number {
  return roundHalfUp(taxableCents * taxBps, 10000);
}

export function priceOrder(lines: readonly LineInput[], policy: PricingPolicy = DEFAULT_POLICY): PricedOrder {
  const priced = lines.map((l) => priceLine(l, policy));
  const subtotalCents = priced.reduce((s, l) => s + l.grossCents, 0);
  const discountCents = priced.reduce((s, l) => s + l.discountCents, 0);
  const taxable = subtotalCents - discountCents;
  const tax = taxCents(taxable, policy.taxBps);
  return {
    lines: priced,
    subtotalCents,
    discountCents,
    taxCents: tax,
    totalCents: subtotalCents - discountCents + tax,
  };
}
