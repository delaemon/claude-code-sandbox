// Write the run report a real property suite would write, with the numbers
// FIXTURE_CASES asks for.
//
// The point of the fixture is that scripts/spec-gate.mjs has to tell a law that
// held over two hundred generated cases from a law that was never evaluated.
// Both reports say "held"; only the counts differ, which is exactly how a
// property-based test passes without testing anything.
import { writeFileSync } from "node:fs";

const cases = Number(process.env.FIXTURE_CASES ?? "0");

writeFileSync(process.env.SPEC_REPORT, JSON.stringify({
  runner: "evals/fixtures/spec/app/report.mjs",
  seed: 1,
  properties: [{ name: "the-fixture-law", cases, outcome: "held", seed: 1, shrinks: 0 }],
  // The schema numbers stay healthy whatever FIXTURE_CASES says, so the one
  // thing this fixture varies is how many cases the property evaluated. A probe
  // that changes two things at once cannot say which of them the gate noticed.
  schemas: [{ name: "Thing", cases: 200, rejections: 200 }],
}, null, 2) + "\n");
