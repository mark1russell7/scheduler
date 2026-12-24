---
"@procedures/scheduler": patch
---

A candidate of `scheduler.multiqueue` has the optional field `affinity`, from 0 to 1. This is a PATCH change because the package is before 1.0.0 and the field is optional.
