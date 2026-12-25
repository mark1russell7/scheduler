---
"@mark1russell7/scheduler": patch
---

A submit event refuses a job that waits for its own end through its parent. This is a PATCH change: it is a fix, and no signature changes.

- Before, such a job passed the submit check and never started. `stateProblems` found the cycle only after the submit.
- A requeue event refuses a job of a group when the waiting jobs of the group wait for the end of that job. Before, the group then never started.
