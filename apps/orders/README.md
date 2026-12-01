# orders — the factory's test subject

A small order pipeline: an HTTP API, a message queue and a worker, written so
that every claim it makes can be checked by a test in some layer. TypeScript run
directly by Node 22 (type stripping), no build step, no dependencies beyond
OpenTelemetry.

## Architecture

```
                  POST /orders (Idempotency-Key)
 client ───────────────────────────────▶ ┌──────────────────┐
        GET /orders/:id, /orders?…,      │   orders-api     │  InMemoryOrderStore
        POST /orders/:id/cancel          │  services/api    │  (behind OrderStore)
                                         └──┬───────────▲───┘
             publish order.created          │           │ POST /internal/orders/:id/transitions
             (traceparent stamped on msg)   │           │ {from:"pending", to, reason, eventId=message id}
                                         ┌──▼───────┐   │ compare-and-set + idempotent per eventId
                                         │ orders-  │   │
                                         │ queue    │   │
                                         │ services/│   │
                                         │ queue    │   │
                                         └──┬───────┘   │
             lease (visibility timeout) ──▶ │           │
             ack / nack(backoff) / reject   │           │
                                         ┌──▼───────────┴───┐
                                         │  orders-worker   │  Inventory (in-memory,
                                         │  services/worker │  RARE-ITEM out of stock)
                                         └──────────────────┘

 packages/core      pure domain: validation, pricing (integer cents), state machine,
                    idempotency ledger, retry/backoff schedule, schema validator, PRNG
 packages/platform  OpenTelemetry setup + W3C propagation, node:http router/client,
                    process wiring (process.shell.ts)
 contracts/         one JSON contract per endpoint and per message, shared by
                    provider and consumer tests
```

State machine: `pending → reserved → paid → shipped`, `pending|reserved →
cancelled` (reason required and must suit the state). The worker moves orders
`pending → reserved` or `pending → cancelled(out_of_stock)`.

**Why the worker goes through the API instead of a shared store.** The API stays
the only writer of orders. Its transition endpoint is compare-and-set on `from`
and idempotent on `eventId` (the queue message id), so a redelivered message is
answered `200 {applied:false}` — at-least-once delivery, exactly-once effect.

**Clock boundary.** `Date.now`, timers and randomness appear only in `main.ts`
and `*.shell.ts`. The broker, the idempotency ledger and the API take a `clock`;
ids come from an injected `newId`.

**Telemetry.** Each service exports OTLP/HTTP JSON to
`OTEL_EXPORTER_OTLP_ENDPOINT` (default `http://127.0.0.1:4318`). One order is one
trace: `POST /orders` → `publish order.created` → queue `POST
/topics/:topic/messages` → worker `process order.created` (parent taken from the
message's `traceparent`) → `POST /internal/orders/:id/transitions`. Context is
passed explicitly, not through an async-local manager. With no collector
listening, export fails quietly; `OTEL_SDK_DISABLED=true` turns it off. Idle
polls and health checks are not traced.

## Running it

```bash
npm run start:queue                                   # PORT=7301
QUEUE_URL=http://127.0.0.1:7301 npm run start:api     # PORT=7300
QUEUE_URL=http://127.0.0.1:7301 API_URL=http://127.0.0.1:7300 npm run start:worker  # PORT=7302
curl -XPOST localhost:7300/orders -H 'idempotency-key: k1' \
  -d '{"customerId":"c1","currency":"USD","lines":[{"sku":"WIDGET","quantity":12}]}'
```

Each process prints `{"event":"listening","service":…,"port":…}` first; `PORT=0`
picks an ephemeral port. Worker knobs: `WORKER_POLL_MS`, `WORKER_VISIBILITY_MS`,
`WORKER_STOCK_JSON`, and `WORKER_CRASH_BEFORE_ACK=N` (fault injection: exit 70
after the Nth transition, before its ack). Queue knobs: `QUEUE_MAX_ATTEMPTS`,
`QUEUE_VISIBILITY_MS`, `QUEUE_BACKOFF_BASE_MS`, `QUEUE_BACKOFF_MAX_MS`.

## Tests

| script | layer | exit codes |
| --- | --- | --- |
| `npm test` | unit: `packages/*/test`, `services/*/test` | 0 / 1 / 2 (no tests found) |
| `npm run test:contract` | contract: `test/contract` | 0 / 1 / 2 / 3 (cannot bind a port) |
| `npm run test:e2e` | e2e: `test/e2e` | 0 / 1 / 2 / 3 |
| `npm run test:load` | load smoke: `test/load/load.ts` | 0 / 1 / 2 / 3 |

`test/run.ts` wraps `node --test`: zero tests is exit 2, never a pass, and a
socket-using layer that cannot bind a loopback port is exit 3 with a reason.

What each layer catches that the others do not:

- **Unit** — the arithmetic and the rules, exhaustively and fast. Property tests
  with a seeded PRNG (`PROPERTY_SEED`, `PROPERTY_CASES`): pricing invariants
  (total = subtotal − discount + tax, integer, never negative; buying one more
  unit never makes a line cheaper), random state-machine operation sequences
  checked against an independent table. Broker semantics with a fake clock
  (visibility, stale leases, backoff, dead-lettering). API and worker logic
  through socket-free `dispatch` and fake ports. Cannot see serialization,
  HTTP, or whether two services agree on a shape.
- **Contract** — that the services agree, through one file each in
  `contracts/`. Providers (api, queue) run in-process over real HTTP and every
  response is validated; every *declared* status must actually be produced
  (dead contract clauses fail). The consumer (worker) is run against a stub
  built from `api.transition.json`: its requests must conform and every declared
  response must be handled deliberately. Contract examples are validated
  against their own schemas, unknown schema keywords are errors, and the route
  tables must equal the set of contract files. A trace test asserts the
  span tree and attributes. Cannot see process wiring or real timers.
- **E2E** — three real processes on ephemeral ports exporting to a throwaway
  OTLP collector. Orders reach `reserved` / `cancelled(out_of_stock)`;
  idempotency holds across sequential and concurrent duplicates (one order,
  one message); a worker crashing between transition and ack is redelivered and
  recognised as a replay (exactly one transition); a SIGKILL with leases in
  flight still yields exactly one transition per order; one order is one trace
  across three processes. Cannot tell you about latency under load.
- **Load** — `LOAD_N` (200) orders at `LOAD_CONCURRENCY` (20): zero 5xx, all
  201, every order settles within `LOAD_SETTLE_MS`, p95 of `POST /orders` under
  `LOAD_P95_MS` (250). Prints one JSON line.

Mutants in `factory.config.json` (`app.mutants`) damage behaviour in core,
broker, API and worker; each was applied by hand and killed by `npm test`.
