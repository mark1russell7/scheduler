---
"@mark1russell7/scheduler": patch
---

The flat multiqueue reads the affinity of a candidate. This is a PATCH change because the package is before 1.0.0 and the new field is optional.

- `MultiqueueCandidate` has the new optional field `affinity`: the part of the files of the candidate that a recent run also needed, from 0 to 1. In a queue, a larger affinity goes after the warm repository and before the age. An overdue candidate does not wait for it.
- `ShareEntry` has the same fact with the name `overlap`, because its `affinity` is the key of the repository.
- With no affinity, each input gives the picks of the last version. With `ranked`, the affinity changes nothing.
