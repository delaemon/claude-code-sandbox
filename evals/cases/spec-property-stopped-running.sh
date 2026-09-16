# A requirement could name a property that no longer ran -- skipped, renamed, or left out of the suite -- and the specification still read as satisfied, because nothing compared what the spec claims against what the run did
#
# Written by scripts/learn.mjs, which ran this case before the row was kept:
# the check had to pass against an unbroken copy and fail against a broken one.
# A row whose case does not catch is not written at all.
LEDGER_ROW=51
CHECK='node scripts/spec-gate.mjs'
break_it() {
  node -e 'const fs=require("fs");const p="app/tests/properties.test.ts";const s=fs.readFileSync(p,"utf8");const a="it(\"flagging-is-its-own-inverse\"";if(!s.includes(a)){console.error("anchor gone; this case proves nothing");process.exit(1)}fs.writeFileSync(p,s.replace(a,"it.skip(\"flagging-is-its-own-inverse\""))'
}
