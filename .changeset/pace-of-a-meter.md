---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

The pace of a meter. `pacePlan` gives the count of units that lets an account with a meter last its window. The count goes down when the use is ahead of the pace, and up when it is behind. The readings measure the use of one unit. `paceEvent` gives the count as the capacity of a resource of the engine. `paceProblems` and `PACE_PARAMS` are new exports too. `@procedures/scheduler` adds `scheduler.pace`.
