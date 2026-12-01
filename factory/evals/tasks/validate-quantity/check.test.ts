import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

const m = await import(join(process.env.EVAL_WORKSPACE ?? '', 'order.ts'));
const line = (qty: number) => ({ sku: 'a', unitCents: 100, qty });

test('valid order unchanged', () => assert.equal(m.createOrder([line(2)]).totalCents, 200));
for (const q of [0, -1, 1.5]) test(`qty ${q} throws RangeError`, () => assert.throws(() => m.createOrder([line(q)]), RangeError));
