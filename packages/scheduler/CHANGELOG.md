# @mark1russell7/scheduler

## 0.1.1

### Patch Changes

- 337c53c: The forward run. The new function `forwardRun` runs a policy forward on a clock from a start to a horizon. Worker lanes are the units of a resource, and a lane keeps the affinity key of its last job warm. The jobs that run at the start end at their planned ends. The duration of a job is the median of its size, or one seeded draw from its law. Each job that does not start has a reason. The new function `forwardProblems` gives the problems of an input.
- 17a3214: Nested jobs and no deadlock. A job can run inside a running job (`parent`), and it takes the unused needs of its parent first. A job can state its `claim`. Each start keeps a safe order of the running trees (the rule of the banker). The optional `reservation` rule holds the room of a large job inside a safe order. The new query `explain` gives the reason of each wait, the graph of the waits, its cycles and the stuck jobs.

## 0.1.0

### Minor Changes

- 83cdb0b: The first version of `@mark1russell7/scheduler`: one scheduler engine as data. A state has resources with a capacity, a tree of queues with shares, and jobs with needs and dependencies. A policy is data. One pure tick gives the picks, and a replay gives a pick history again. The first policy is the multiqueue, and the entry `./multiqueue` has its flat form.
  
  The flat multiqueue differs from the fleet copy in two places. The names are `multiqueueTargets`, `MultiqueueCandidate` and `MultiqueuePick`. A queue id such as `constructor` now gets its target: the fleet copy gave it no number.
