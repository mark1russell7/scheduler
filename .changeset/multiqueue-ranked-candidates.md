---
"@mark1russell7/scheduler": patch
---

The flat entry of the multiqueue takes a rank of the candidates. This is a PATCH change because the package is before 1.0.0 and the new field is optional.

- `MultiqueueInput` has the new optional field `ranked`. With `true`, the order of the candidates is their rank. The rank then decides in a queue in place of the priority, the warm repository and the age.
- The overdue rule still goes first. An overdue candidate, and each candidate of a better priority than one of them, goes before the other candidates of its queue.
- With no `ranked`, each input gives the picks of the last version.
