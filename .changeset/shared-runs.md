---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

A simulation is faster, and one call answers many lists of speedup edges. This is a PATCH change because the packages are before 1.0.0, the new exports are additions, and each result has the same bytes as before.

- `simulateSpeedups(input, variants)` gives the simulation of an input, and the volume of each variant with other speedup edges. A variant takes the state of the base run until the first time that differs.
- The procedure `scheduler.simulateSpeedups` gives the same value, with a span, metrics and a log record.
- A clock step of a simulation asks the policy for a job and does no general tick. The two runs of each worth share their first part with the base run.
- The policies `fifo`, `strict-priority`, `shortest-job`, `shortest-remaining`, `fair-share` and `drf` find their job with one pass over the ready jobs.
- Two gates in CI hold the speed: the gain over the release 0.2.1 at 445 jobs, and the growth law from 100 to 10000 jobs.
