---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

`sizeRemaining` calls `remainderQuantile` of `@mark1russell7/rigor-generators` 0.2.13. This is a PATCH change: it is a fix, and the signature stays the same.

At the probability 0, the rest of a list of measured sizes is now the distance to the next size above the done part. Before, it was 0. The other probabilities give the same values.
