---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

The event `cancel` removes a waiting job from a state. This is a PATCH change: before 1.0.0, a feature raises PATCH.

- The event refuses a job that does not wait. It also refuses a job with dependent or nested jobs, and the message names them.
- The state keeps no new record of the job. A job of a group leaves its group, and the other jobs of the group start together.
- A submit event refuses a dependency on a job that stopped and was cancelled, because such a dependency does not end.
- `scheduler.replay` takes the event too.
