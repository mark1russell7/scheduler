---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

The entry `@mark1russell7/scheduler/context` gives the context plan of a job. It compares continue, resume, clear, fork and fresh. It has the affinity rule, the parent rule and the closed form of a fresh worker with its valid range. `@procedures/scheduler` adds `scheduler.contextPlan`, `scheduler.affinity` and `scheduler.parents`.
