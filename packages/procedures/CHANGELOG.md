# @procedures/scheduler

## 0.1.7

### Patch Changes

- Updated dependencies [3227341]
  - @mark1russell7/scheduler@0.3.1

## 0.1.6

### Patch Changes

- Updated dependencies [bd924a3]
- Updated dependencies [02f2294]
  - @mark1russell7/scheduler@0.3.0

## 0.1.5

### Patch Changes

- 7e2d29d: A new entry `/load` makes a seeded stream of jobs that share a machine, and runs the policies of the engine on it. `loadJobs` gives the jobs, `runLoad` gives the record of each job, the samples and the score, and `compareLoads` gives the score of each policy on the same jobs. The procedures `scheduler.load` and `scheduler.loadCompare` give the same values. PATCH: new exports before 1.0.0, and no other change.
- Updated dependencies [7e2d29d]
  - @mark1russell7/scheduler@0.2.5

## 0.1.4

### Patch Changes

- Updated dependencies [e8b9051]
  - @mark1russell7/scheduler@0.2.4

## 0.1.3

### Patch Changes

- 5af056b: A simulation is faster, and one call answers many lists of speedup edges. This is a PATCH change because the packages are before 1.0.0, the new exports are additions, and each result has the same bytes as before.
  
  - `simulateSpeedups(input, variants)` gives the simulation of an input, and the volume of each variant with other speedup edges. A variant takes the state of the base run until the first time that differs.
  - The procedure `scheduler.simulateSpeedups` gives the same value, with a span, metrics and a log record.
  - A clock step of a simulation asks the policy for a job and does no general tick. The two runs of each worth share their first part with the base run.
  - The policies `fifo`, `strict-priority`, `shortest-job`, `shortest-remaining`, `fair-share` and `drf` find their job with one pass over the ready jobs.
  - Two gates in CI hold the speed: the gain over the release 0.2.1 at 445 jobs, and the growth law from 100 to 10000 jobs.
- Updated dependencies [5af056b]
  - @mark1russell7/scheduler@0.2.3

## 0.1.2

### Patch Changes

- cfe3edd: The event `cancel` removes a waiting job from a state. This is a PATCH change: before 1.0.0, a feature raises PATCH.
  
  - The event refuses a job that does not wait. It also refuses a job with dependent or nested jobs, and the message names them.
  - The state keeps no new record of the job. A job of a group leaves its group, and the other jobs of the group start together.
  - A submit event refuses a dependency on a job that stopped and was cancelled, because such a dependency does not end.
  - `scheduler.replay` takes the event too.
- cfe3edd: The forward run takes groups on worker lanes, and nested jobs. This is a PATCH change: before 1.0.0, a feature raises PATCH.
  
  - `forwardRun`, `planPicks` and `policyTable` refused these jobs before. An input that they took before gives the same result.
  - A group takes one free lane for each of its waiting jobs at the same time.
  - A nested job takes no lane. Its parent ends at its planned end or at the end of its last nested job, the later of the two.
  - The new reason `parent` tells that a nested job does not start because its parent does not start.
  - The use of a resource in the replay table counts the needs that a nested job takes from its parent one time.
  - `scheduler.forward`, `scheduler.plan` and `scheduler.table` take these jobs too.
- a8fada2: The procedures `scheduler.pool`, `scheduler.poolAccounts` and `scheduler.planValue`. This is a PATCH change because the package is before 1.0.0 and each procedure is new.
- cfe3edd: The prune of the ended records keeps the size of a state. This is a PATCH change: before 1.0.0, a feature raises PATCH.
  
  - `pruneEnded({ state, policy, now, keep })` removes the ended records that no later tick of the policy reads. The later picks stay the same.
  - The new event `prune` is for the history of a service. `replay` and `scheduler.replay` take it.
  - `policyHistoryMs` gives the time for which a policy reads an ended record. A policy of a host tells it with the optional `historyMs` of its `PolicyDefinition`.
  - The new procedure `scheduler.prune` gives the same value, with the count of the records and of the removed records on its span and its log record.
- cfe3edd: `sizeRemaining` calls `remainderQuantile` of `@mark1russell7/rigor-generators` 0.2.13. This is a PATCH change: it is a fix, and the signature stays the same.
  
  At the probability 0, the rest of a list of measured sizes is now the distance to the next size above the done part. Before, it was 0. The other probabilities give the same values.
- cfe3edd: The simulator has four procedures. This is a PATCH change before 1.0.0: each one is new, and no signature changes.
  
  - `scheduler.simulate` gives the value curve with bands, the finish of each group, the critical index and the worth of each job.
  - `scheduler.simulateCompare` runs each policy on the same seeds, and gives the paired difference of the value volume from the first policy.
  - `scheduler.simulateReplay` runs the input of a stored record again, and tells which fields differ.
  - `scheduler.sizeFit` fits the size law of each size class from measured sizes.
  
  Each call has a span, metrics and a log record with counts only.
- Updated dependencies [cfe3edd]
- Updated dependencies [cfe3edd]
- Updated dependencies [a8fada2]
- Updated dependencies [cfe3edd]
- Updated dependencies [a8fada2]
- Updated dependencies [cfe3edd]
- Updated dependencies [cfe3edd]
- Updated dependencies [cfe3edd]
  - @mark1russell7/scheduler@0.2.2

## 0.1.1

### Patch Changes

- 27ff61e: A candidate of `scheduler.multiqueue` has the optional field `affinity`, from 0 to 1. This is a PATCH change because the package is before 1.0.0 and the field is optional.
- 27ff61e: The procedure `scheduler.worth` gives the worth of each item over a graph of impacts, and the paths and the incoming edges of one item. It refuses a graph with a problem. Each call has a span, a count, a duration and a log record. This is a PATCH change because the package is before 1.0.0 and the procedure is new.
- 27ff61e: The procedure `scheduler.scenarioScores` gives one score of a scenario for each job, by the exact formula of `SCENARIO_SCORES`. It refuses a job without a fact of the formula. This is a PATCH change because the package is before 1.0.0 and the procedure is new.
- Updated dependencies [27ff61e]
- Updated dependencies [27ff61e]
- Updated dependencies [27ff61e]
  - @mark1russell7/scheduler@0.2.1

## 0.1.0

### Minor Changes

- 8ec1071: The first version. The scheduler engine as procedures of `@procedures/client`: `scheduler.tick`, `scheduler.replay`, `scheduler.explain` and `scheduler.forward`. Each procedure gives the value of the plain function of `@mark1russell7/scheduler`. A value that the engine refuses gives an `InvocationError` with the code `VALIDATION_ERROR`. Each call has a span, a count, a duration and a log record.

### Patch Changes

- 0a542ff: `comparePlans` and `scheduler.compare` tell a move in the order. A job with the same start, worker and end, but another rank, has the new kind `order`. Before, it had the kind `same`. Each change also has the field `rankShift`. Both take any two lists of picks with the job, the rank, the worker and the times, not only a full plan.
- f4c3e80: The entry `@mark1russell7/scheduler/context` gives the context plan of a job. It compares continue, resume, clear, fork and fresh. It has the affinity rule, the parent rule and the closed form of a fresh worker with its valid range. `@procedures/scheduler` adds `scheduler.contextPlan`, `scheduler.affinity` and `scheduler.parents`.
- d9462a8: The policy `lease-queue` gives the grants of a lease broker: a nested job first, then an urgent tier, then the priority with aging in steps. The first job of the queue gets a hold, and a later job starts only when it cannot delay that job. `leaseHoldOf` gives the hold of a view. The replay of 42 recorded logs of a broker gives the same grants.
- d9462a8: A policy for each level of a shared computer, as data: the rack, a host, a virtual machine and a job. `LEVEL_POLICY_SPACE` is the strategy space of the policies `fixed`, `in-order` and `most-room`. `levelProblems` is the config check: it refuses floors or limits over the capacity of a box. `levelReorg` gives the steps that let one share grow, with each shrink before the growth. `@procedures/scheduler` adds `scheduler.levelCheck` and `scheduler.levelReorg`.
- d9462a8: The new procedure `scheduler.multiqueue` gives the picks of the flat multiqueue, for a caller that keeps its own state. This is a PATCH change because the package is before 1.0.0 and the procedure is new.
  
  - The input is the input of `multiqueueOrder` with an optional `limit`. It takes the queues that go first (`first`), the rank of the candidates (`ranked`) and the tiers of the overdue rule.
  - Each pick has its `tier`: `urgent`, `overdue` or `share`. The span and the log record have the count of the picks of each tier.
  - Queues with a problem, for example a share of 0, give a `VALIDATION_ERROR` with each problem.
- d9462a8: The pace of a meter. `pacePlan` gives the count of units that lets an account with a meter last its window. The count goes down when the use is ahead of the pace, and up when it is behind. The readings measure the use of one unit. `paceEvent` gives the count as the capacity of a resource of the engine. `paceProblems` and `PACE_PARAMS` are new exports too. `@procedures/scheduler` adds `scheduler.pace`.
- c0e1826: The machine of a job in a pool of machines. The new function `placeJob(input)` keeps a job at its home when the home has the room. If not, it gives the machine where the job is ready first, with the time to copy its files. A job with a zone does not leave it. The procedure `scheduler.place` gives the same value, with a span, a count, a duration and a log record.
- 13a5a56: The policy id on the signals, and the replay table as a procedure.
  
  - The span, the log record and the two metrics of each call with a policy have the new attribute `scheduler.policy`. Its value is the kind of the policy, or `_OTHER` for a kind that the package does not know. The metrics thus give the rate, the errors and the duration of each policy.
  - `scheduler.table` gives the value of `policyTable`: one forward run for each policy of a list, on the same jobs. Its span and its log record have the list of the policy ids. Its metric points have no policy id.
  - `POLICY_ATTRIBUTE`, `OTHER_POLICY`, `policyId`, `schedulerTable` and the type `TableInput` are new exports.
  
  Before 1.0.0, a new feature raises PATCH, so this change is a PATCH change.
- 175f329: The replay of a real pick history with the multiqueue. This is a PATCH change because the packages are before 1.0.0 and each export is new.
  
  - `multiqueueReplay` of the entry `/multiqueue` gives one pick of the policy for each start of a history. The input has the jobs with their open windows and run lengths, the starts and the runs that go on.
  - Each pick has its wait, the rule that gave it and the mark of a switch to another repository. The starts with no open job are in `idle`.
  - `@procedures/scheduler` adds `scheduler.multiqueueReplay`. Its span and its log record have the counts of the jobs, the starts, the picks of each rule, the switches and the idle starts.
- d04f048: The procedure `scheduler.scenarioPolicy` reads the policy block of a scenario with `parseScenarioPolicy`. It gives the policy with each param, the id and the problems of the block. A bad block is not an error: the call gives its problems. The call has a span, metrics and a log record with the count of the problems.
- 8ec1071: The records of the picks as procedures. `scheduler.picks` gives the value of `recordTick`, `scheduler.plan` gives the value of `planPicks`, and `scheduler.compare` gives the value of `comparePlans`. Each call has a span, a count, a duration and a log record.
- d9462a8: The other policies of a forward plan. The policies `priority-order`, `score-order` and `due-order` keep the order of the state in a tie. `Job.score` is a new optional field, and `score-order` reads it. `QueueTree.last` names the queue of a last tier: its jobs start only when no other queue gives a pick. `withLastTier` gives this tier to a policy of a host. A queue can have the flag `first`. A pick of the multiqueue has the field `tier`: `urgent`, `overdue` or `share`. A level of a pick has it only for `urgent` and `overdue`, so the stored histories do not change. `scenarioRun` gives the policy of the engine and the tree of queues for the policy of a scenario. `@procedures/scheduler` adds `scheduler.scenarioRun`.
- 0d36742: The state of a plan at a time as a procedure. `scheduler.state` gives the value of `stateAt`. Each call has a span, a count, a duration and a log record.
- d9462a8: The topology policy space and its cost model, in the new entry `@mark1russell7/scheduler/topology`.
  
  - `TOPOLOGY_SPACE` is a strategy space of the ways to put work items into model sessions. It has eight axes with closed sets of values, the constraints between them and the presets `T1` to `T9`.
  - `episodeCost` gives the cost of the calls of one episode with a compaction cycle. The weights of the tokens are an input, so the cost is in each unit.
  - `continueCost`, `clearCost`, `freshCost`, `forkCost` and `resumeCost` give the cost of one item for each context policy. `contextChoice` gives the policy of the rule, and `freshClosedForm` gives the closed form of a fresh worker against continue.
  - `pairMergeUpsPerHour`, `countPairMergeUps` and `prCiDollars` give the coordination cost. `workerLimits` gives the workers of the demand, the plan pool, the CI money, the starts and the memory.
  - `simulateTopologies` runs each topology on the same items and draws. It gives the cost, the finish, the workers and the peaks with bands. Its record has the canonical hash of the input and of the output.
  
  The new procedures `scheduler.topology` and `scheduler.contextChoice` give the same values, with a span, metrics and a log record for each call.
  
  Before 1.0.0, a new feature raises PATCH.
- Updated dependencies [0a542ff]
- Updated dependencies [c23a1f6]
- Updated dependencies [f4c3e80]
- Updated dependencies [337c53c]
- Updated dependencies [befdbce]
- Updated dependencies [4a6d0cb]
- Updated dependencies [d9462a8]
- Updated dependencies [d9462a8]
- Updated dependencies [4413db1]
- Updated dependencies [d9462a8]
- Updated dependencies [d9462a8]
- Updated dependencies [17a3214]
- Updated dependencies [d9462a8]
- Updated dependencies [d9462a8]
- Updated dependencies [8ec1071]
- Updated dependencies [c0e1826]
- Updated dependencies [175f329]
- Updated dependencies [fdb8aa3]
- Updated dependencies [723137a]
- Updated dependencies [d04f048]
- Updated dependencies [031fa82]
- Updated dependencies [9f5a470]
- Updated dependencies [232a083]
- Updated dependencies [7552a43]
- Updated dependencies [0d36742]
- Updated dependencies [d9462a8]
- Updated dependencies [d9462a8]
  - @mark1russell7/scheduler@0.2.0
