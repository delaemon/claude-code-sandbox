# The property suite exited 0 having written no run report, and the gate had nothing to read. A suite whose files were never collected exits 0 too, so the exit code alone cannot tell a run that passed from a run that did not happen
#
# Written by scripts/learn.mjs, which ran this case before the row was kept:
# the check had to pass against an unbroken copy and fail against a broken one.
# A row whose case does not catch is not written at all.
LEDGER_ROW=54
CHECK='node scripts/spec-gate.mjs'
break_it() {
  node -e 'const fs=require("fs");const p="app/tests/properties.test.ts";const s=fs.readFileSync(p,"utf8");const a="afterAll(() => {";if(!s.includes(a)){console.error("anchor gone; this case proves nothing");process.exit(1)}fs.writeFileSync(p,s.replace("afterAll(() => {\n  writeReport(report());\n});","void writeReport;"))'
}
