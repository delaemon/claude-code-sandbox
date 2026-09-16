## 2026-09-16 — v3: put a symbolic layer in front of the code, not only behind it

**Decision**: the requirement becomes an executable artefact, and everything
downstream is read out of it rather than written beside it.

1. `spec/*.spec.json` — a requirement is a record with an id, the prose someone
   asked for, the same thing said precisely, the schemas it constrains and the
   properties that hold when it is met. Two files: the application's, and the
   kernel's own.
2. `app/src/spec/` — a dependency-free kernel. `schema.ts` (combinators plus
   `Infer<>`), `gen.ts` (`arbitrary` derives a generator from a schema's own
   structure; `corrupt` derives a value the schema must refuse), `property.ts`
   (`forAll` with shrinking, `checkSchema`, and a run report carrying case
   counts).
3. `app/src/pure/schemas.ts` is now the definition of every shape, and
   `types.ts` is `Infer<typeof …Schema>` five times over. Nothing is declared
   twice.
4. `scripts/spec-gate.mjs` — the eighteenth gate, in the fast tier. Deletes the
   report, runs the property command, and compares the spec against the run in
   both directions.

**Why**: v1 and v2 put every symbolic check *after* the code — tests, mutants,
seventeen gates, an eval suite replaying old failures. All of it asks, of
finished work, "is this wrong?". None of it asks whether the thing being built
was ever specified, and a language model that writes both the code and the test
will write a test that passes for the same reason the code is wrong. Ledger
row 3 is that failure already on record here.

The alternative was `zod` and `fast-check`, which are better libraries than the
two hundred lines in `app/src/spec/schema.ts`. Rejected for a reason and a
half. The reason: `AGENTS.md` says depend on node and POSIX shell and nothing
else, and `.claude/settings.json` deliberately does not allowlist `npm
install` — a kernel that needed a package fetch to run is a kernel the gates
cannot run on a fresh checkout. The half: neither library reports how many
cases a property evaluated, and that number turned out to be the whole point.
A project that already has both should keep them and put the floor on top.

The alternative for the gate was reading a report the `tests` gate left behind,
which would have saved a second per run. Rejected on ledger row 32 — a gate that
read a build made before the change under test reported a failure that was
already fixed, and would as readily have reported a pass already broken. It
deletes the report and requires it back.

**Verified**: every claim above was watched failing first.

- **The gate's five refusals**, each driven against a broken copy of the tree: a
  property skipped in the suite, a property left at `{ runs: 1 }`, a property no
  requirement names, a requirement naming no property, and a validator changed
  to accept everything. All five exit 1 and name what is wrong; the unbroken
  copy exits 0.
- **`evals/fixtures/spec/`** drives the zero-case rule from both sides. The same
  fixture reports 200 cases and must pass, then 0 cases and must fail —
  ledger row 15 is a comparison that passed because everything in it was equally
  broken, so a check seen only to fail is not evidence.
- **Two mutants the example tests do not notice.** Measured, not assumed:
  `schema-shrugs-at-an-unknown-field` and `shrinking-leaves-the-schema` leave
  `board/game/rng/view.test.ts` green and fail `properties.test.ts`. That is the
  argument for the properties existing, and `mutate.mjs` re-runs it. 11 mutants,
  11 killed.
- **Ledger rows 51–54**, each written by `scripts/learn.mjs`, which replayed the
  break before keeping the row.
- **One circularity avoided rather than caught**, and written down so the next
  person does not have to notice it twice. The obvious
  `adjacency-counts-mined-neighbours` compares `cell.adjacent` against a count
  taken from `neighbours()` — the same helper the `neighbour-offset-dropped`
  mutant damages, so both sides of the equation move together and the law holds
  on wrong code. The neighbour arithmetic and the flood-fill closure in
  `properties.test.ts` are written out again from the definition instead, and
  that mutant dying is what says the difference is real.
- 18 gates green in one run, `doctor.sh` 48 ok / 2 note / 0 failed, and
  `evals/run.sh` 23 replayed, 23 still caught.

**Not claimed**: there is no solver here and nothing derives an implementation
from a specification. `docs/NEUROSYMBOLIC.md` says what the ceiling is —
refinements are predicates rather than a decision procedure, generation is
random rather than exhaustive, and "type-driven" describes the tests, not the
code.

**Cost**: ~700,000 tokens at the time of writing (227k output, 472k cache
write, 364 fresh input; cache reads excluded, per `CLAUDE.md`). The per-turn
rows are in `audit_log/turns.jsonl`, which is the measured record — this line
is a summary of it and not a substitute.
