import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_POLICY, lineDiscountCents, mulberry32, pick, priceLine, priceOrder, randInt, roundHalfUp, taxCents,
  type LineInput, type PricingPolicy,
} from "../src/index.ts";

const SEED = Number(process.env.PROPERTY_SEED ?? 20261201);
const CASES = Number(process.env.PROPERTY_CASES ?? 400);

test("roundHalfUp rounds halves up and everything else to nearest", () => {
  assert.equal(roundHalfUp(5, 10), 1); // 0.5 -> 1
  assert.equal(roundHalfUp(4, 10), 0); // 0.4 -> 0
  assert.equal(roundHalfUp(15, 10), 2); // 1.5 -> 2
  assert.equal(roundHalfUp(14999, 10000), 1);
  assert.equal(roundHalfUp(0, 7), 0);
});

test("tax is rounded half-up to the cent, not truncated", () => {
  // 1000 cents at 8.25% = 82.5 cents -> 83
  assert.equal(taxCents(1000, 825), 83);
  // 1212 cents at 8.25% = 99.99 -> 100 (truncation would give 99)
  assert.equal(taxCents(1212, 825), 100);
  // 1201 cents at 8.25% = 99.0825 -> 99
  assert.equal(taxCents(1201, 825), 99);
});

test("no discount below the first tier", () => {
  assert.equal(lineDiscountCents(9, 1000, DEFAULT_POLICY.tiers), 0);
});

test("discount is marginal: only units at or above a tier get its rate", () => {
  // 10 units @ 1000: unit 10 gets 5% -> 50 cents
  assert.equal(lineDiscountCents(10, 1000, DEFAULT_POLICY.tiers), 50);
  // 50 units: units 10..49 (40) at 5% + unit 50 at 10% = 2000 + 100 = 2100
  assert.equal(lineDiscountCents(50, 1000, DEFAULT_POLICY.tiers), 2100);
  // 120 units: 40*5% + 50*10% + 21*15% of 1000 = 2000 + 5000 + 3150
  assert.equal(lineDiscountCents(120, 1000, DEFAULT_POLICY.tiers), 10150);
});

test("a worked order: subtotal, discount, tax on the discounted amount, total", () => {
  const order = priceOrder([
    { sku: "WIDGET", quantity: 12, unitPriceCents: 1299 },
    { sku: "GIZMO", quantity: 1, unitPriceCents: 899 },
  ]);
  // WIDGET: gross 15588; discount floor(3 units * 500bps * 1299 / 10000) = floor(194.85) = 194
  assert.equal(order.lines[0]?.discountCents, 194);
  assert.equal(order.subtotalCents, 15588 + 899);
  assert.equal(order.discountCents, 194);
  // taxable 16293 * 8.25% = 1344.1725 -> 1344
  assert.equal(order.taxCents, 1344);
  assert.equal(order.totalCents, 16487 - 194 + 1344);
});

function randomPolicy(rng: () => number): PricingPolicy {
  const t1 = randInt(rng, 2, 20);
  const t2 = t1 + randInt(rng, 1, 40);
  return {
    tiers: [
      { minQuantity: t1, bps: randInt(rng, 0, 1500) },
      { minQuantity: t2, bps: randInt(rng, 1500, 4000) },
    ],
    taxBps: randInt(rng, 0, 2500),
  };
}

function randomLines(rng: () => number): LineInput[] {
  const n = randInt(rng, 1, 8);
  return Array.from({ length: n }, (_, i) => ({
    sku: `SKU-${i}`,
    quantity: randInt(rng, 1, 999),
    unitPriceCents: pick(rng, [1, 7, 99, 100, 1299, randInt(rng, 1, 10_000_000)]),
  }));
}

test(`property: total = subtotal - discount + tax, all integer, never negative (seed ${SEED}, ${CASES} cases)`, () => {
  const rng = mulberry32(SEED);
  for (let c = 0; c < CASES; c++) {
    const policy = c % 2 === 0 ? DEFAULT_POLICY : randomPolicy(rng);
    const lines = randomLines(rng);
    const o = priceOrder(lines, policy);
    const ctx = `case ${c}, seed ${SEED}: ${JSON.stringify({ lines, policy })}`;
    for (const v of [o.subtotalCents, o.discountCents, o.taxCents, o.totalCents]) {
      assert.ok(Number.isSafeInteger(v) && v >= 0, `non-integer or negative amount ${v} — ${ctx}`);
    }
    assert.equal(o.subtotalCents, lines.reduce((s, l) => s + l.quantity * l.unitPriceCents, 0), ctx);
    assert.equal(o.discountCents, o.lines.reduce((s, l) => s + l.discountCents, 0), ctx);
    assert.ok(o.discountCents <= o.subtotalCents, `discount exceeds subtotal — ${ctx}`);
    // Tax is on what the customer pays for goods, i.e. after discount.
    const taxable = o.subtotalCents - o.discountCents;
    const exactTax = (taxable * policy.taxBps) / 10000;
    assert.ok(Math.abs(o.taxCents - exactTax) <= 0.5, `tax ${o.taxCents} is not ${exactTax} rounded — ${ctx}`);
    assert.equal(o.totalCents, o.subtotalCents - o.discountCents + o.taxCents, ctx);
    for (const l of o.lines) {
      assert.equal(l.netCents, l.grossCents - l.discountCents, ctx);
      assert.ok(l.netCents >= 0, ctx);
    }
  }
});

test(`property: buying one more unit never makes a line cheaper (seed ${SEED})`, () => {
  const rng = mulberry32(SEED + 1);
  const policies = [DEFAULT_POLICY, randomPolicy(rng), randomPolicy(rng), randomPolicy(rng)];
  for (const policy of policies) {
    for (let p = 0; p < 25; p++) {
      const unitPriceCents = p === 0 ? 1000 : randInt(rng, 1, 1_000_000);
      let prev = -1;
      for (let q = 1; q <= 150; q++) {
        const net = priceLine({ sku: "X", quantity: q, unitPriceCents }, policy).netCents;
        assert.ok(net >= prev, `net fell from ${prev} to ${net} at quantity ${q}, price ${unitPriceCents}, tiers ${JSON.stringify(policy.tiers)}`);
        prev = net;
      }
    }
  }
});

test("property: pricing is deterministic and independent of line order", () => {
  const rng = mulberry32(SEED + 2);
  for (let c = 0; c < 100; c++) {
    const lines = randomLines(rng);
    const a = priceOrder(lines);
    const b = priceOrder([...lines].reverse());
    assert.equal(a.totalCents, b.totalCents);
    assert.deepEqual(a, priceOrder(lines));
  }
});
