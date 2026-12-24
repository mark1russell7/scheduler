---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

A policy for each level of a shared computer, as data: the rack, a host, a virtual machine and a job. `LEVEL_POLICY_SPACE` is the strategy space of the policies `fixed`, `in-order` and `most-room`. `levelProblems` is the config check: it refuses floors or limits over the capacity of a box. `levelReorg` gives the steps that let one share grow, with each shrink before the growth. `@procedures/scheduler` adds `scheduler.levelCheck` and `scheduler.levelReorg`.
