# @mark1russell7/scheduler

## 0.2.0

### Minor Changes

- c23a1f6: The conservative backfill policy and the gang start of a group of jobs.
  
  - `conservative-backfill` is a new kind of policy. Each waiting job gets a reservation at the earliest time at which its claim fits, in the base order of first in first out. A later job starts out of order only when it delays no reservation. It takes the params of `backfill`. `CONSERVATIVE_BACKFILL_POLICY` is a new export.
  - The optional field `group` of a job is the id of its group. The waiting jobs of a group start in the same tick, or no job of the group starts. A policy picks a group by any one of its jobs, and each started job is one pick with the levels of the choice. A job with no group starts as before.
  - `stateProblems` reports a group with jobs in two queues, a group with two parents and a group that waits for itself. A submit event that makes a group wait for itself is refused.
  - The reservation of a job of a group holds the sum of the claims of the group. The two backfill policies use the sum of the claims of a group too.
  - The explain query has the new reason `group` and the new edge kind `group`. A job of a group that waits only for another job of its group gets this reason.
  - The forward run with lanes refuses a job of a group, because each lane picks one job.
  
  The types `WaitReason` and `WaitEdgeKind` get the member `group`. A caller with an exhaustive switch over them needs a new case. Before 1.0.0, a breaking change raises MINOR, so this change is a MINOR change.

### Patch Changes

- 337c53c: The forward run. The new function `forwardRun` runs a policy forward on a clock from a start to a horizon. Worker lanes are the units of a resource, and a lane keeps the affinity key of its last job warm. The jobs that run at the start end at their planned ends. The duration of a job is the median of its size, or one seeded draw from its law. Each job that does not start has a reason. The new function `forwardProblems` gives the problems of an input.
- befdbce: Hybrid policies as terms of the combinators of `@mark1russell7/strategy-space`. A term is JSON data: a config of the policy space, or a combinator with its arguments. `resolveTerm(term, registry)` gives the policy of a term, and `hybridPolicy(kind, term, registry)` gives a definition with its own kind for a registry.
  
  - `sequence`: the first argument chooses a queue with its pick, and the second argument picks from the jobs of that queue.
  - `fallback`: the second argument picks when the first gives no job.
  - `portfolio`: each argument proposes one job, and the pick rule `vote`, `oldest`, `priority` or `deadline` chooses one.
  - `dispatch`: a measure of the view (`ready`, `blocked`, `running`, `oldest-wait` or `utilization`) chooses the argument by its limits.
  
  `termProblems(term, registry)` gives the problems of a value, with the place of each problem. `policyTerm`, `termText`, `viewMeasure`, `POLICY_COMBINATORS`, `PORTFOLIO_PICKS`, `DISPATCH_MEASURES` and `MAX_TERM_DEPTH` are new exports too.
- 17a3214: Nested jobs and no deadlock. A job can run inside a running job (`parent`), and it takes the unused needs of its parent first. A job can state its `claim`. Each start keeps a safe order of the running trees (the rule of the banker). The optional `reservation` rule holds the room of a large job inside a safe order. The new query `explain` gives the reason of each wait, the graph of the waits, its cycles and the stuck jobs.
- 8ec1071: The records of the picks. The new function `recordTick` gives the picks and the state of `tick`, and a record of each pick: the rule that chose the job and the jobs that the pick passed, each with its reasons. The new function `planPicks` gives the plan of a forward run as pick records, with a default horizon of one hour. The new function `comparePlans` gives the change of each job between two plans.
- fdb8aa3: The replay table of the policies. `policyTable(input, policies, registry)` runs each policy on one input with `forwardRun`. Each row has the count of the jobs that start, a summary of the waits, the span of the run and the use of each resource. The package has the new dependency `@mark1russell7/rigor-statistics`.
- 031fa82: The share policies and backfill. The registry `POLICIES` has five more policies: `fair-share` (with decayed usage and the param `halfLifeMs`), `stride` (with the param `windowMs`), `lottery` (seeded draws by share) and `drf` (dominant resource fairness). Each one reads the tree of queues and the shares, and keeps no state between ticks. `backfill` is EASY backfill: the first job that cannot start gets a reservation at its shadow time, and a later job starts only when its estimate ends before that time or fits in the extra room.
  
  The view of a policy has two new optional fields: `blocked`, the jobs that cannot start, and `needed`, the jobs that a running job waits for. A view without them stays good.
- 9f5a470: The simulator. The new entry `@mark1russell7/scheduler/simulate` runs a seeded Monte Carlo of a policy over the dependency graph of the jobs, with the tick of the engine on a clock.
  
  - The input is data: jobs with dependencies, a value for each day after the ship and an optional group, a lognormal size law for each size class, workers as a count or as counts by day, a review stage with fix rounds, speedup edges, streams of new jobs, a horizon and a policy.
  - `simulate(input)` gives the value curve with p10, p50 and p90 bands, its velocity and acceleration, the value volume, the finish of each group at p50 and p80, the critical index and the worth of each job, and a record of the runs with the content hash of the input.
  - `compareSimulations(input, policies)` runs each policy on the same seeds and gives the paired difference of each volume from the first policy.
  - `fitSizeLaws`, `simulationProblems`, `simulationSeeds`, `withPriorities`, `costOfDelayScores` and `worthScores` are new exports of the entry too.
  
  The package has the new dependency `@mark1russell7/rigor-statistics`. Before 1.0.0, a new feature raises PATCH.
- 7552a43: The single-queue policies. The registry `POLICIES` has five more policies: `fifo`, `strict-priority` (with aging), `shortest-job`, `shortest-remaining` and `earliest-deadline`. Each policy is data with typed params, and each one is an option of the policy space. A tie goes to the earlier `since`, and then to the lower id.
  
  A job has the new optional field `deadline`. A state without it stays good. The new function `sizeRemaining` gives a quantile of the rest of a size after a done part.
- 0d36742: The state of a plan at a time. The new function `stateAt(plan, at)` gives the place of each job: `backlog`, `queue`, `worker` or `done`. Each job is in exactly one place, and its places go in that order. `placeAt` and `JOB_PLACES` are new exports too. The new entry `@mark1russell7/scheduler/state-at` has only these functions, for a page in a browser. Each pick of `planPicks` has the new field `since`: the time from which the job can start. The plan has the new field `running`: the jobs that run at the start.

## 0.1.0

### Minor Changes

- 83cdb0b: The first version of `@mark1russell7/scheduler`: one scheduler engine as data. A state has resources with a capacity, a tree of queues with shares, and jobs with needs and dependencies. A policy is data. One pure tick gives the picks, and a replay gives a pick history again. The first policy is the multiqueue, and the entry `./multiqueue` has its flat form.
  
  The flat multiqueue differs from the fleet copy in two places. The names are `multiqueueTargets`, `MultiqueueCandidate` and `MultiqueuePick`. A queue id such as `constructor` now gets its target: the fleet copy gave it no number.
