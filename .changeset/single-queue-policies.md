---
"@mark1russell7/scheduler": patch
---

The single-queue policies. The registry `POLICIES` has five more policies: `fifo`, `strict-priority` (with aging), `shortest-job`, `shortest-remaining` and `earliest-deadline`. Each policy is data with typed params, and each one is an option of the policy space. A tie goes to the earlier `since`, and then to the lower id.

A job has the new optional field `deadline`. A state without it stays good. The new function `sizeRemaining` gives a quantile of the rest of a size after a done part.
