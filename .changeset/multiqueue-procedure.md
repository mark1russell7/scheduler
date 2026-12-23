---
"@procedures/scheduler": patch
---

The new procedure `scheduler.multiqueue` gives the picks of the flat multiqueue, for a caller that keeps its own state. This is a PATCH change because the package is before 1.0.0 and the procedure is new.

- The input is the input of `multiqueueOrder` with an optional `limit`. It takes the queues that go first (`first`), the rank of the candidates (`ranked`) and the tiers of the overdue rule.
- Each pick has its `tier`: `urgent`, `overdue` or `share`. The span and the log record have the count of the picks of each tier.
- Queues with a problem, for example a share of 0, give a `VALIDATION_ERROR` with each problem.
