# A property-based test that evaluated zero cases reported as a law that held. An empty generator, a filter nothing survives or a run count left at 0 never calls the law, and every library there is reports that as green
#
# Written by scripts/learn.mjs, which ran this case before the row was kept:
# the check had to pass against an unbroken copy and fail against a broken one.
# A row whose case does not catch is not written at all.
LEDGER_ROW=52
CHECK='bash scripts/doctor.sh'
break_it() {
  node -e 'const fs=require("fs");const p="scripts/spec-gate.mjs";const s=fs.readFileSync(p,"utf8");if(!s.includes("ran.cases < minCases")){console.error("the floor is gone already; this case proves nothing");process.exit(1)}fs.writeFileSync(p,s.split("ran.cases < minCases").join("false"))'
}
