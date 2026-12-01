# Ledger

Every failure this factory has had, paired with the check that catches it now.
A row without a check that fails on the broken version is not a row.

| # | failure | check |
| --- | --- | --- |
| 1 | (inherited) An application command exiting 3 was rendered as "did not run" while the gates passed. | `factory/test/gates` — exit translation test |
| 2 | (inherited) A mutant counted as killed because the suite crashed, not because a test reported a failure. | `factory/test/gates` — mutation gate distinguishes reported failure from crash |
| 3 | (inherited) An unconfigured gate printed `ok`. | gates return 3 for missing app commands; only `full` tier may say "all gates pass" |
| 4 | (inherited) A guard was hollowed out in a rewrite that a line diff could not see. | `guard-weakening` gate compares effective state against the base branch |
