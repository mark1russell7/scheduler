---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

`comparePlans` and `scheduler.compare` tell a move in the order. A job with the same start, worker and end, but another rank, has the new kind `order`. Before, it had the kind `same`. Each change also has the field `rankShift`. Both take any two lists of picks with the job, the rank, the worker and the times, not only a full plan.
