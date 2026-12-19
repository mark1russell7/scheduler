---
"@mark1russell7/scheduler": patch
---

The state of a plan at a time. The new function `stateAt(plan, at)` gives the place of each job: `backlog`, `queue`, `worker` or `done`. Each job is in exactly one place, and its places go in that order. `placeAt` and `JOB_PLACES` are new exports too. The new entry `@mark1russell7/scheduler/state-at` has only these functions, for a page in a browser. Each pick of `planPicks` has the new field `since`: the time from which the job can start. The plan has the new field `running`: the jobs that run at the start.
