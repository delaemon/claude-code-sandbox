# A schema that accepted anything passed every round-trip test written against it: generating from it and validating back only asks whether valid values are valid, which is true of a validator that refuses nothing
#
# Written by scripts/learn.mjs, which ran this case before the row was kept:
# the check had to pass against an unbroken copy and fail against a broken one.
# A row whose case does not catch is not written at all.
LEDGER_ROW=53
CHECK='node scripts/spec-gate.mjs'
break_it() {
  node -e 'const fs=require("fs");const p="app/src/spec/schema.ts";const s=fs.readFileSync(p,"utf8");const a=" if (!(key in fields)) issues.push";if(!s.includes(a)){console.error("anchor gone; this case proves nothing");process.exit(1)}fs.writeFileSync(p,s.replace(/\n *if \(!\(key in fields\)\) issues\.push[^\n]*\n/,"\n"))'
}
