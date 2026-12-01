/** Provider side of the queue contracts, against the real broker over HTTP. */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { Coverage, httpContract, loadContracts, requestProblems, responseProblems, type HttpContract } from "../support/contracts.ts";
import { call, startStack, type Exchange, type Stack } from "../support/stack.shell.ts";

let stack: Stack;
const coverage = new Coverage();
before(async () => { stack = await startStack({ maxAttempts: 2 }); });
after(async () => { await stack.close(); });

async function exchange(name: string, path: string, init: Parameters<typeof call>[1] = {}): Promise<Exchange> {
  const c = httpContract(name);
  const r = await call(`${stack.queueUrl}${path}`, { method: c.method, ...init });
  coverage.hit(name, r.status);
  assert.deepEqual(responseProblems(c, r.status, r.body, r.headers), [], `${c.method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r;
}

test("request examples are accepted", async () => {
  for (const name of ["queue.publish", "queue.lease"]) {
    for (const ex of httpContract(name).examples?.request ?? []) {
      assert.deepEqual(requestProblems(httpContract(name), { body: ex }), []);
      const path = name === "queue.publish" ? "/topics/examples/messages" : "/topics/examples/leases";
      assert.ok((await exchange(name, path, { body: ex })).status < 300);
    }
  }
});

test("publish, lease, ack, and the stale-lease 404", async () => {
  await exchange("queue.healthz", "/healthz");
  const pub = await exchange("queue.publish", "/topics/t1/messages", { body: { payload: { n: 1 } } });
  assert.equal(pub.status, 201);
  assert.equal((await exchange("queue.publish", "/topics/t1/messages", { body: { nope: 1 } })).status, 400);
  assert.equal((await exchange("queue.publish", "/topics/BAD TOPIC/messages", { body: { payload: 1 } })).status, 400);
  const lease = await exchange("queue.lease", "/topics/t1/leases", { body: { max: 5, visibilityMs: 1000 } });
  assert.equal(lease.body.messages.length, 1);
  assert.equal(lease.body.messages[0].id, pub.body.id);
  assert.equal((await exchange("queue.lease", "/topics/t1/leases", { body: { max: 0 } })).status, 400);
  const leaseId = lease.body.messages[0].leaseId;
  assert.equal((await exchange("queue.ack", `/leases/${leaseId}/ack`)).status, 200);
  assert.equal((await exchange("queue.ack", `/leases/${leaseId}/ack`)).status, 404);
});

test("nack requeues, then dead-letters at maxAttempts; reject; stats and dead-letters conform", async () => {
  for (const ex of httpContract("queue.nack").examples?.request ?? []) assert.deepEqual(requestProblems(httpContract("queue.nack"), { body: ex }), []);
  await exchange("queue.publish", "/topics/t2/messages", { body: { payload: "x" } });
  let l = (await exchange("queue.lease", "/topics/t2/leases", { body: {} })).body.messages[0];
  assert.equal((await exchange("queue.nack", `/leases/${l.leaseId}/nack`, { body: { delayMs: 0 } })).body.status, "requeued");
  l = (await exchange("queue.lease", "/topics/t2/leases", { body: {} })).body.messages[0];
  assert.equal(l.attempt, 2);
  assert.equal((await exchange("queue.nack", `/leases/${l.leaseId}/nack`, { body: { delayMs: -1 } })).status, 400);
  assert.equal((await exchange("queue.nack", `/leases/${l.leaseId}/nack`, { body: {} })).body.status, "dead_lettered");
  assert.equal((await exchange("queue.nack", `/leases/${l.leaseId}/nack`, { body: {} })).status, 404);

  await exchange("queue.publish", "/topics/t2/messages", { body: { payload: "poison" } });
  l = (await exchange("queue.lease", "/topics/t2/leases", { body: {} })).body.messages[0];
  assert.equal((await exchange("queue.nack", `/leases/${l.leaseId}/nack`, { body: { reject: true } })).body.status, "dead_lettered");

  const dead = await exchange("queue.dead-letters", "/topics/t2/dead-letters");
  assert.deepEqual(dead.body.messages.map((m: { reason: string }) => m.reason), ["max_attempts", "rejected"]);
  const stats = await exchange("queue.stats", "/topics/t2/stats");
  assert.equal(stats.body.deadLettered, 2);
});

test("every response status declared in contracts/queue.*.json was produced", () => {
  const q = loadContracts().filter((c): c is HttpContract => c.kind === "http" && c.service === "queue");
  assert.deepEqual(coverage.missing(q), []);
});
