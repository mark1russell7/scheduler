---
"@procedures/scheduler": patch
---

The simulator has four procedures. This is a PATCH change before 1.0.0: each one is new, and no signature changes.

- `scheduler.simulate` gives the value curve with bands, the finish of each group, the critical index and the worth of each job.
- `scheduler.simulateCompare` runs each policy on the same seeds, and gives the paired difference of the value volume from the first policy.
- `scheduler.simulateReplay` runs the input of a stored record again, and tells which fields differ.
- `scheduler.sizeFit` fits the size law of each size class from measured sizes.

Each call has a span, metrics and a log record with counts only.
