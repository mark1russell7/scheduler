---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

The forward run takes groups on worker lanes, and nested jobs. This is a PATCH change: before 1.0.0, a feature raises PATCH.

- `forwardRun`, `planPicks` and `policyTable` refused these jobs before. An input that they took before gives the same result.
- A group takes one free lane for each of its waiting jobs at the same time.
- A nested job takes no lane. Its parent ends at its planned end or at the end of its last nested job, the later of the two.
- The new reason `parent` tells that a nested job does not start because its parent does not start.
- The use of a resource in the replay table counts the needs that a nested job takes from its parent one time.
- `scheduler.forward`, `scheduler.plan` and `scheduler.table` take these jobs too.
