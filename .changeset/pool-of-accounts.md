---
"@mark1russell7/scheduler": patch
---

The pool of the weekly limits of many accounts, and the value of a plan. This is a PATCH change because the package is before 1.0.0 and each export is new.

- `poolOf` adds the capacity that is left in the weekly window of each account, and gives the time at which the pool is empty at one pace. `accountsFromReadings` finds the accounts in a log of readings that names no account.
- `paceOf`, `poolSummary` and `poolText` give the tokens of one day and the text of a pool.
- `planValue` gives the value curve of one plan, with its velocity and its acceleration. `valueCurve` and `dailyChange` are its parts.
- `@mark1russell7/text` is a new dependency.
