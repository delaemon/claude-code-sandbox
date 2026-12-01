import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CANCEL_REASONS, ORDER_STATES, canTransition, isTerminal, mulberry32, pick, transition,
  type CancelReason, type OrderState, type Stateful,
} from "../src/index.ts";

/** The specification, written independently of the implementation's table. */
const ALLOWED = new Set([
  "pending>reserved", "pending>cancelled",
  "reserved>paid", "reserved>cancelled",
  "paid>shipped",
]);
const REASONS: Record<string, CancelReason[]> = {
  pending: ["customer", "out_of_stock"],
  reserved: ["customer", "payment_failed"],
};

const fresh = (): Stateful => ({ state: "pending", cancelReason: null, version: 0 });

test("canTransition matches the specification for every pair", () => {
  for (const from of ORDER_STATES) {
    for (const to of ORDER_STATES) {
      assert.equal(canTransition(from, to), ALLOWED.has(`${from}>${to}`), `${from} -> ${to}`);
    }
  }
});

test("the happy path runs to shipped and bumps the version each step", () => {
  let o = fresh();
  for (const to of ["reserved", "paid", "shipped"] as OrderState[]) {
    const r = transition(o, to);
    assert.ok(r.ok, `${o.state} -> ${to}`);
    assert.equal(r.value.version, o.version + 1);
    o = r.value;
  }
  assert.equal(o.state, "shipped");
  assert.ok(isTerminal(o.state));
});

test("cancel needs a reason, and the reason must fit the state", () => {
  const r1 = transition(fresh(), "cancelled");
  assert.equal(r1.ok, false);
  assert.equal(!r1.ok && r1.error, "reason_required");
  const r2 = transition(fresh(), "cancelled", "payment_failed");
  assert.equal(!r2.ok && r2.error, "reason_not_allowed");
  const r3 = transition(fresh(), "cancelled", "out_of_stock");
  assert.ok(r3.ok);
  assert.equal(r3.value.cancelReason, "out_of_stock");
  const r4 = transition(fresh(), "reserved", "customer");
  assert.equal(!r4.ok && r4.error, "reason_not_allowed");
});

test("transition never mutates its input", () => {
  const o = fresh();
  transition(o, "reserved");
  assert.deepEqual(o, fresh());
});

test("shipped and cancelled are terminal", () => {
  for (const s of ["shipped", "cancelled"] as OrderState[]) {
    for (const to of ORDER_STATES) {
      for (const reason of [undefined, ...CANCEL_REASONS]) {
        const r = transition({ state: s, cancelReason: s === "cancelled" ? "customer" : null, version: 3 }, to, reason);
        assert.equal(r.ok, false, `${s} -> ${to} (${reason}) must be rejected`);
      }
    }
  }
});

const SEED = Number(process.env.PROPERTY_SEED ?? 20261201);

test(`property: random operation sequences never reach an illegal state (seed ${SEED})`, () => {
  const rng = mulberry32(SEED);
  for (let run = 0; run < 300; run++) {
    let o = fresh();
    const trail: string[] = [];
    for (let step = 0; step < 12; step++) {
      const to = pick(rng, ORDER_STATES);
      const reason = pick(rng, [undefined, undefined, ...CANCEL_REASONS]);
      const before = o;
      const r = transition(o, to, reason);
      trail.push(`${before.state}->${to}(${reason ?? "-"}):${r.ok ? "ok" : r.error}`);
      const ctx = `seed ${SEED} run ${run}: ${trail.join(" ")}`;
      const expectedOk =
        ALLOWED.has(`${before.state}>${to}`) &&
        (to === "cancelled" ? reason !== undefined && (REASONS[before.state] ?? []).includes(reason) : reason === undefined);
      assert.equal(r.ok, expectedOk, `accepted/rejected wrongly — ${ctx}`);
      if (r.ok) {
        o = r.value;
        assert.equal(o.version, before.version + 1, ctx);
      }
      // Invariants of every reachable state.
      assert.ok((ORDER_STATES as readonly string[]).includes(o.state), ctx);
      assert.equal(o.state === "cancelled", o.cancelReason !== null, `cancelled iff a reason is recorded — ${ctx}`);
      if (isTerminal(before.state)) assert.deepEqual(o, before, `terminal state left — ${ctx}`);
    }
  }
});
