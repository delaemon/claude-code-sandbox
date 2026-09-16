# spec/

The symbolic half. Requirements, written so that something can execute them.

A requirement in a markdown file is prose, and prose is missed — the sentence
this repository keeps rediscovering. So a requirement here is a record with an
identifier, and it names the **schemas** it constrains and the **properties**
that hold when it is satisfied. `scripts/spec-gate.mjs` then asks the only
question that matters about a specification:

> is every requirement attached to something that ran?

and the inverse, which is the one people forget:

> did anything run that no requirement asked for?

A requirement naming no property is a wish. A property no requirement names is
a test whose reason for existing is lost the moment its author does.

## The shape

One `*.spec.json` per subject, in this directory.

```json
{
  "subject": "minesweeper",
  "requirements": [
    {
      "id": "R-FLAG-PROTECTS",
      "requirement": "A player marks a cell they believe holds a mine, and clicking it afterwards must not open it.",
      "spec": "reveal(g, x, y) === g whenever the cell at (x, y) is flagged.",
      "schemas": ["Game"],
      "properties": ["a-flagged-cell-cannot-be-revealed", "flagging-is-its-own-inverse"]
    }
  ]
}
```

| field | is |
| --- | --- |
| `id` | stable, unique, and quoted by the property that discharges it |
| `requirement` | what someone asked for, in their words |
| `spec` | the same thing said precisely enough to argue about |
| `schemas` | the data this requirement talks about, by schema name |
| `properties` | the laws that hold if it is met, by property name |

`requirement` and `spec` are both kept on purpose. The first is what can be
checked against a person; the second is what can be checked against a machine,
and the gap between them is where most of the damage happens. Collapsing them
into one field would hide whichever one got rewritten to match the code.

## What the gate does with it

`scripts/spec-gate.mjs` deletes the run report, runs the application's property
command, and reads what came back. It fails when:

- a requirement names no property, or names one that did not run;
- a requirement names a schema the run did not exercise;
- a property ran but no requirement names it;
- a property ran **fewer cases than the floor** — including zero, which is the
  way a property-based test passes without testing anything;
- a schema was exercised but never rejected a single value, which is how a
  validator that accepts everything looks from the outside.

The last two are the same failure this repository was built around, one level
up: a check that could not run must not look like a check that passed. A
`forAll` over an empty generator is green. A schema of `unknown` is green.
Neither has asked anything.

## Why JSON and not markdown

Three engines read this repository and none of them own it. A table in a
markdown file is read by a person or by a regex that will eventually be wrong;
a record with an id is read by `spec-gate.mjs` the same way every time. The
prose lives in the `requirement` field, where it is data rather than layout.
