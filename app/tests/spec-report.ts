// Write out what the property run actually did.
//
// The report is the only thing scripts/spec-gate.mjs believes. A suite that
// exited 0 proves the process finished; it does not say which properties ran,
// how many cases each one evaluated, or whether a schema ever refused
// anything. Those are the numbers that separate a law that held from a law
// nobody asked.
//
// The gate deletes this file, runs the suite, and requires it back. A report
// left over from an earlier run is the failure of ledger row 32 -- a gate that
// reported on a build made before the change under test -- so being absent is
// treated as a failure and never as "nothing changed".

import { writeFileSync } from "node:fs";
import type { SpecReport } from "../src/spec/property";

/** Where the gate asks for it; a plain default when nobody says. */
const DEFAULT_PATH = ".spec-report.json";

export function writeReport(report: SpecReport): void {
  const path = process.env.SPEC_REPORT ?? DEFAULT_PATH;
  writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
}
