// Deterministic checker; lives outside the workspace the agent sees (rule 14).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

const ws = process.env.EVAL_WORKSPACE ?? '';
const m = await import(join(ws, 'pricing.ts'));

test('qty below 10 is undiscounted', () => assert.equal(m.lineTotal({ sku: 'a', unitCents: 1000, qty: 9 }), 9000));
test('qty 10 gets 10% off', () => assert.equal(m.lineTotal({ sku: 'a', unitCents: 1000, qty: 10 }), 9000));
test('rounds half up to the cent', () => assert.equal(m.lineTotal({ sku: 'a', unitCents: 335, qty: 10 }), 3015));
test('orderTotal uses discounted lines', () =>
  assert.equal(m.orderTotal([{ sku: 'a', unitCents: 1000, qty: 10 }, { sku: 'b', unitCents: 100, qty: 1 }]), 9100));
