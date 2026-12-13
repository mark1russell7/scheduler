---
"@mark1russell7/scheduler": minor
---

The conservative backfill policy and the gang start of a group of jobs.

- `conservative-backfill` is a new kind of policy. Each waiting job gets a reservation at the earliest time at which its claim fits, in the base order of first in first out. A later job starts out of order only when it delays no reservation. It takes the params of `backfill`. `CONSERVATIVE_BACKFILL_POLICY` is a new export.
- The optional field `group` of a job is the id of its group. The waiting jobs of a group start in the same tick, or no job of the group starts. A policy picks a group by any one of its jobs, and each started job is one pick with the levels of the choice. A job with no group starts as before.
- `stateProblems` reports a group with jobs in two queues, a group with two parents and a group that waits for itself. A submit event that makes a group wait for itself is refused.
- The reservation of a job of a group holds the sum of the claims of the group. The two backfill policies use the sum of the claims of a group too.
- The explain query has the new reason `group` and the new edge kind `group`. A job of a group that waits only for another job of its group gets this reason.
- The forward run with lanes refuses a job of a group, because each lane picks one job.

The types `WaitReason` and `WaitEdgeKind` get the member `group`. A caller with an exhaustive switch over them needs a new case. Before 1.0.0, a breaking change raises MINOR, so this change is a MINOR change.
