# The seam

v3 of this harness is an attempt at the neurosymbolic arrangement with the
parts that actually exist today. It is worth being exact about what that means
here, because the word is usually doing more work than the system under it.

**There is no solver, no theorem prover and no program synthesis in this
repository.** Nothing derives an implementation from a specification. What v3
changes is not who writes the code — a language model still does — but *what
the code has to satisfy before anyone believes it*, and how much of that is
executable rather than read.

## Two halves, and where they meet

| | does | is good at | fails by |
| --- | --- | --- | --- |
| **neural** | proposes: the spec's wording, the schema, the implementation, the laws | covering ground fast, and being plausible | being plausible while wrong, and agreeing with itself |
| **symbolic** | decides: types, schemas, refinements, properties, the gates | never being talked round | only covering what someone wrote down |

The failure mode the symbolic half exists for is specific. A language model
that writes the code *and* the test that checks it will happily write a test
that passes for the same reason the code is wrong — the circular assertion.
This repository has one on record: `docs/LEDGER.md` row 3, colour tests that
passed when two palette entries were swapped because they asserted against the
same palette they tested.

So the seam is: **the neural half may propose anything; the symbolic half
decides, and its decisions are executed rather than reviewed.**

## What moved in v3

v1 and v2 put the symbolic half *after* the code. Tests, mutation testing,
seventeen gates, an eval suite replaying past failures — all of it asking, of
finished work, "is this wrong?".

v3 puts a symbolic layer *before* the code as well:

```
requirement   spec/*.spec.json        prose, with an id, in a record
    ↓
specification the `spec` field        the same thing, said precisely
    ↓
schema        app/src/pure/schemas.ts one definition, executable
    ↓ Infer<>
type          app/src/pure/types.ts   read out of the schema, never written twice
    ↓
logic         app/src/pure/*.ts       written against the type
    ↓
law           app/tests/properties    over values generated from the schema
```

Every arrow but the last two is checked by `scripts/spec-gate.mjs`. The last
two are checked by `tsc` and by the property runner.

## The three techniques, and what each one actually buys

### Schema validation with a static type interface

`app/src/spec/schema.ts` is a combinator library — 200 lines, no dependencies —
where a schema is **one** definition and the static type is read out of it:

```ts
export const CellSchema = named("Cell", object({
  mine: bool(),
  adjacent: int(0, 8),
  state: enumOf("hidden", "revealed", "flagged"),
}));

export type Cell = Infer<typeof CellSchema>;   // { mine: boolean; adjacent: number; ... }
```

The usual arrangement is an `interface` for the compiler and a hand-written
guard for the boundary. They drift, silently, because nothing compares them.
Here there is nothing to compare: adding a field adds it to both, and the
validator is what runs when a value arrives from a URL, a saved game or another
process. TypeScript checks what the code *says* about a value; the schema
checks the value.

Refinements carry what a type cannot say — "`cells` is exactly `width * height`
long", "`mines` is the number of mined cells". Those are the invariants a bug
breaks first, and no interface can hold them.

### Type-driven generation

`arbitrary(schema)` walks the schema's own structure and returns `Arb<Infer<S>>`
— a generator whose values are, by construction, the inhabitants of the type
under test. The type comes along: `arbitrary(CellSchema)` is an `Arb<Cell>`
without anyone saying so.

This is the part that stops the tests from being a list of cases someone
thought of. Change the schema and the inputs change with it; there is no second
place to keep in step.

The same walk runs backwards. `corrupt(schema, value)` damages one leaf, having
first seen that leaf refuse the damage — which is how a validator that accepts
everything gets caught, and it cannot be caught any other way. Generating from
a schema and validating back only ever asks whether valid values are valid, and
that is true of a schema of `unknown`.

### Property-based testing

A law over generated values rather than a row of examples, with shrinking, so
what gets reported is the smallest counterexample rather than whatever was
drawn on case 137.

The claim that this earns its keep is not an opinion here. Two mutants in
`harness.config.json` — `schema-shrugs-at-an-unknown-field` and
`shrinking-leaves-the-schema` — are killed by the properties and by nothing
else: the four example test files are green against both. That is the evidence,
and it is re-run by `node scripts/mutate.mjs` on every full gate run.

## What the gate refuses

The whole arrangement has one way of being worthless, and it is the same one
this repository keeps meeting: **a check that could not run must not look like
a check that passed.**

Property-based testing has a particularly quiet version of it. A `forAll` over
an empty generator is green. A filter nothing survives is green. `{ runs: 0 }`,
left in after a debugging session, is green. In every library there is, a law
that was never evaluated and a law that held are the same output.

So the run report carries **case counts**, the runner refuses a run of fewer
than one case, and `scripts/spec-gate.mjs` puts a floor under both counts and
under the number of values each schema refused. Ledger rows 51 to 54 are the
four shapes, each with an eval case that reproduces it.

## What this is not, and what it would take

Being clear about the ceiling is the point of writing it down.

- **The refinements are predicates, not a decision procedure.** `refine(…)` runs
  a TypeScript function at validation time. A real refinement type system would
  reject a program that *could* violate it; this rejects a value that *did*.
- **Generation is random, not exhaustive.** Two hundred cases from a seeded
  generator is evidence, not proof. Exhaustive small-scope checking — every
  board up to 3×3, say — would be a genuine step up and is not here.
- **A property is only as good as its statement.** The trap is restating the
  implementation: `board.adjacent === countUsingTheSameHelper` is an identity
  and holds just as well when the helper is wrong. The neighbour arithmetic and
  the flood-fill closure in `app/tests/properties.test.ts` are written out again
  from the definition for exactly this reason, and `neighbour-offset-dropped` is
  the mutant that proves the difference.
- **Nothing derives the logic.** "Type-driven" here means the *tests* are driven
  by the types. Deriving an implementation from a schema is synthesis, and what
  is honest to say is that a language model writing code against a schema, a
  set of laws and a gate that refuses vacuity is the nearest thing available —
  not that the code was derived.

## Running it

```bash
node scripts/spec-gate.mjs     # every requirement traced to a law that ran
bash scripts/gates.sh --fast   # that, and the six other gates an edit can break
bash scripts/gates.sh          # all eighteen, including the mutants above
```
