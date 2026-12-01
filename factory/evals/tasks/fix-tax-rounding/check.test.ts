import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

const m = await import(join(process.env.EVAL_WORKSPACE ?? '', 'tax.ts'));

test('rounds half up', () => assert.equal(m.taxCents(1005, 1000), 101));
test('rounds down below half', () => assert.equal(m.taxCents(1004, 1000), 100));
test('exact values unchanged', () => assert.equal(m.taxCents(2000, 2000), 400));
