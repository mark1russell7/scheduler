# @mark1russell7/scheduler

## 0.3.1

### Patch Changes

- 3227341: The package uses `@mark1russell7/text` 0.2. The problems of a hybrid term take their capital first letter from `upperFirst` of its entry `./case`. Each message is the same. PATCH: a dependency update with no effect on the public API.

## 0.3.0

### Minor Changes

- bd924a3: Three rules of a lease broker are data of the engine. The policy `lease-queue` has the param `openHold`: with `claim`, a hold with no start keeps the claim of the first job in place of its needs. A job has the field `reserve`: the room above the capacity that a forced start can use. A job has the field `loanMs`: with the room `lendable` of the state and the param `loanMaxMs` of the policy, it borrows room for a limited time. The tick takes each loan back and gives it in `loanEnds`. The entry `/load` runs jobs with a claim, a reserve and a loan. MINOR, the bump of a breaking change before 1.0.0: the types `WaitReason`, `PassReason` and `FactEvent` have one more member each, so a full `switch` over them needs one more case. The new fields and params are optional, and their defaults keep the earlier picks.

### Patch Changes

- 02f2294: `slope(series, window)` gives the change of a series for each step over a window. The velocity and the acceleration of a value curve are this one function. `planValue`, `dailyChange` and the simulator of `/simulate` read it, and they read one sum of the values by day. Their results do not change. PATCH, the bump of a new export before 1.0.0.

## 0.2.5

### Patch Changes

- 7e2d29d: A new entry `/load` makes a seeded stream of jobs that share a machine, and runs the policies of the engine on it. `loadJobs` gives the jobs, `runLoad` gives the record of each job, the samples and the score, and `compareLoads` gives the score of each policy on the same jobs. The procedures `scheduler.load` and `scheduler.loadCompare` give the same values. PATCH: new exports before 1.0.0, and no other change.

## 0.2.4

### Patch Changes

- e8b9051: The rank of a job uses one comparison for the order of two jobs with an equal rank. The result of each function is the same. PATCH: an internal change with no effect on the public API.

## 0.2.3

### Patch Changes

- 5af056b: A simulation is faster, and one call answers many lists of speedup edges. This is a PATCH change because the packages are before 1.0.0, the new exports are additions, and each result has the same bytes as before.
  
  - `simulateSpeedups(input, variants)` gives the simulation of an input, and the volume of each variant with other speedup edges. A variant takes the state of the base run until the first time that differs.
  - The procedure `scheduler.simulateSpeedups` gives the same value, with a span, metrics and a log record.
  - A clock step of a simulation asks the policy for a job and does no general tick. The two runs of each worth share their first part with the base run.
  - The policies `fifo`, `strict-priority`, `shortest-job`, `shortest-remaining`, `fair-share` and `drf` find their job with one pass over the ready jobs.
  - Two gates in CI hold the speed: the gain over the release 0.2.1 at 445 jobs, and the growth law from 100 to 10000 jobs.

## 0.2.2

### Patch Changes

- cfe3edd: The event `cancel` removes a waiting job from a state. This is a PATCH change: before 1.0.0, a feature raises PATCH.
  
  - The event refuses a job that does not wait. It also refuses a job with dependent or nested jobs, and the message names them.
  - The state keeps no new record of the job. A job of a group leaves its group, and the other jobs of the group start together.
  - A submit event refuses a dependency on a job that stopped and was cancelled, because such a dependency does not end.
  - `scheduler.replay` takes the event too.
- cfe3edd: The simulator and a tick over a long queue are faster. This is a PATCH change because the package is before 1.0.0, no export changes, and the picks stay the same.
  
  - An index holds the open jobs of a run. It changes only at a ship, a new job or a start, so a clock step does not read the dependencies of each waiting job.
  - A tick calculates the facts of a start one time for the jobs with the same needs and the same claim.
  - One pick of the multiqueue looks at each entry one time and does no sort.
  - A plan of 1688 jobs with 100 runs takes about 9 seconds of processor time with the policy `multiqueue`. It took more than 2 minutes before.
  - A dependency of a simulation now opens only at the ship of its own job. Before, a job whose id had the form `ship <id>` opened the jobs that depend on `<id>`.
- a8fada2: A tick over a long queue does less work. The engine made a map of the running jobs for each waiting job at each pick. Now it makes this map only for a job with a parent. Each policy gives the same picks as before.
  
  PATCH: an internal change with no effect on the public API.
- cfe3edd: The forward run takes groups on worker lanes, and nested jobs. This is a PATCH change: before 1.0.0, a feature raises PATCH.
  
  - `forwardRun`, `planPicks` and `policyTable` refused these jobs before. An input that they took before gives the same result.
  - A group takes one free lane for each of its waiting jobs at the same time.
  - A nested job takes no lane. Its parent ends at its planned end or at the end of its last nested job, the later of the two.
  - The new reason `parent` tells that a nested job does not start because its parent does not start.
  - The use of a resource in the replay table counts the needs that a nested job takes from its parent one time.
  - `scheduler.forward`, `scheduler.plan` and `scheduler.table` take these jobs too.
- a8fada2: The pool of the weekly limits of many accounts, and the value of a plan. This is a PATCH change because the package is before 1.0.0 and each export is new.
  
  - `poolOf` adds the capacity that is left in the weekly window of each account, and gives the time at which the pool is empty at one pace. `accountsFromReadings` finds the accounts in a log of readings that names no account.
  - `paceOf`, `poolSummary` and `poolText` give the tokens of one day and the text of a pool.
  - `planValue` gives the value curve of one plan, with its velocity and its acceleration. `valueCurve` and `dailyChange` are its parts.
  - `@mark1russell7/text` is a new dependency.
- cfe3edd: The prune of the ended records keeps the size of a state. This is a PATCH change: before 1.0.0, a feature raises PATCH.
  
  - `pruneEnded({ state, policy, now, keep })` removes the ended records that no later tick of the policy reads. The later picks stay the same.
  - The new event `prune` is for the history of a service. `replay` and `scheduler.replay` take it.
  - `policyHistoryMs` gives the time for which a policy reads an ended record. A policy of a host tells it with the optional `historyMs` of its `PolicyDefinition`.
  - The new procedure `scheduler.prune` gives the same value, with the count of the records and of the removed records on its span and its log record.
- cfe3edd: `sizeRemaining` calls `remainderQuantile` of `@mark1russell7/rigor-generators` 0.2.13. This is a PATCH change: it is a fix, and the signature stays the same.
  
  At the probability 0, the rest of a list of measured sizes is now the distance to the next size above the done part. Before, it was 0. The other probabilities give the same values.
- cfe3edd: A submit event refuses a job that waits for its own end through its parent. This is a PATCH change: it is a fix, and no signature changes.
  
  - Before, such a job passed the submit check and never started. `stateProblems` found the cycle only after the submit.
  - A requeue event refuses a job of a group when the waiting jobs of the group wait for the end of that job. Before, the group then never started.

## 0.2.1

### Patch Changes

- 27ff61e: The flat multiqueue reads the affinity of a candidate. This is a PATCH change because the package is before 1.0.0 and the new field is optional.
  
  - `MultiqueueCandidate` has the new optional field `affinity`: the part of the files of the candidate that a recent run also needed, from 0 to 1. In a queue, a larger affinity goes after the warm repository and before the age. An overdue candidate does not wait for it.
  - `ShareEntry` has the same fact with the name `overlap`, because its `affinity` is the key of the repository.
  - With no affinity, each input gives the picks of the last version. With `ranked`, the affinity changes nothing.
- 27ff61e: The worth of an item over a graph of impacts. This is a PATCH change because the package is before 1.0.0 and each export is new.
  
  - `worthOf` of the new entry `/worth` gives the worth of each item: its own value over a horizon, and the value that it brings forward in the items that it makes faster. An edge names an item or a group, and a graph can have cycles.
  - `worthPaths` gives the paths of one item with the most value. `worthEdgesIn` gives the edges that make one item faster. `worthProblems` gives the problems of a graph.
- 27ff61e: The scores of a scenario have exact definitions. This is a PATCH change because the package is before 1.0.0 and each export is new. No policy id and no result changes.
  
  - The policies `cost-of-delay` and `worth-per-token` name a goal, and the caller sets the score. Two callers can thus use one name for two formulas.
  - `SCENARIO_SCORES` gives one id, one formula and the facts of each score: `value-per-size`, `priority-reach-per-size`, `worth-per-size` and `worth-per-used-token`. `scenarioScore` calculates one score.
  - `valuePerSizeScores` of the entry `/simulate` is a second name of `costOfDelayScores`.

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
- d9462a8: The overdue rule of the multiqueue keeps the order of the priorities. This is a MINOR change because the package is before 1.0.0 and the pick order changes, which is a breaking change of behavior.
  
  - In a queue, the order is the priority, then an overdue entry, then a warm affinity key, then the oldest entry. Before this change, an overdue entry went before each entry of a better priority.
  - Across the queues, an overdue first entry gets the pick, also over the shares. Of the overdue first entries, the best priority goes first, then the oldest entry. Before this change, the oldest overdue first entry got the pick, also when an overdue first entry of a better priority waited.
  - The overdue rule is one tier or a list of tiers. An entry is overdue when one tier holds it. A tier with `afterMs: 0` makes its priorities urgent. One rule object stays good.
  - The multiqueue policy of the engine has two new params: `urgent`, with the default `false`, and `urgentMaxPriority`, with the default 0. With `urgent: true`, each job of a priority up to `urgentMaxPriority` is overdue at once. The policy then holds two tiers: the tier of `overdue` and the urgent tier. The defaults keep the picks of the old params.
  
  Only the golden records of inputs with an overdue rule change. These are 28 of the 160 seeded inputs of the multiqueue and 11 of the 120 seeded inputs of the forward run. The recorded plan of the forward run also changes.

### Patch Changes

- 0a542ff: `comparePlans` and `scheduler.compare` tell a move in the order. A job with the same start, worker and end, but another rank, has the new kind `order`. Before, it had the kind `same`. Each change also has the field `rankShift`. Both take any two lists of picks with the job, the rank, the worker and the times, not only a full plan.
- f4c3e80: The entry `@mark1russell7/scheduler/context` gives the context plan of a job. It compares continue, resume, clear, fork and fresh. It has the affinity rule, the parent rule and the closed form of a fresh worker with its valid range. `@procedures/scheduler` adds `scheduler.contextPlan`, `scheduler.affinity` and `scheduler.parents`.
- 337c53c: The forward run. The new function `forwardRun` runs a policy forward on a clock from a start to a horizon. Worker lanes are the units of a resource, and a lane keeps the affinity key of its last job warm. The jobs that run at the start end at their planned ends. The duration of a job is the median of its size, or one seeded draw from its law. Each job that does not start has a reason. The new function `forwardProblems` gives the problems of an input.
- befdbce: Hybrid policies as terms of the combinators of `@mark1russell7/strategy-space`. A term is JSON data: a config of the policy space, or a combinator with its arguments. `resolveTerm(term, registry)` gives the policy of a term, and `hybridPolicy(kind, term, registry)` gives a definition with its own kind for a registry.
  
  - `sequence`: the first argument chooses a queue with its pick, and the second argument picks from the jobs of that queue.
  - `fallback`: the second argument picks when the first gives no job.
  - `portfolio`: each argument proposes one job, and the pick rule `vote`, `oldest`, `priority` or `deadline` chooses one.
  - `dispatch`: a measure of the view (`ready`, `blocked`, `running`, `oldest-wait` or `utilization`) chooses the argument by its limits.
  
  `termProblems(term, registry)` gives the problems of a value, with the place of each problem. `policyTerm`, `termText`, `viewMeasure`, `POLICY_COMBINATORS`, `PORTFOLIO_PICKS`, `DISPATCH_MEASURES` and `MAX_TERM_DEPTH` are new exports too.
- 4a6d0cb: A job id that is a key of `Object.prototype`, for example `constructor`, gets the same plan as other ids. Before, `forwardRun` and `planPicks` took a function or an object as a planned end, and `forwardProblems` skipped a check.
- d9462a8: The package comes from a build with newer versions of the build tools. Its API does not change.
- d9462a8: The policy `lease-queue` gives the grants of a lease broker: a nested job first, then an urgent tier, then the priority with aging in steps. The first job of the queue gets a hold, and a later job starts only when it cannot delay that job. `leaseHoldOf` gives the hold of a view. The replay of 42 recorded logs of a broker gives the same grants.
- 4413db1: The grants of a tree of leases. The new entry `@mark1russell7/scheduler/lease-tree` imports no module. `footOf`, `drawnOf` and `unusedOf` give the room of a tree and the unused hold of a lease. `drawOf` gives the parts of a grant from the chain of outer leases, the free room and the lenders. `heldNodes`, `isStuck`, `blocksItself` and `deadlockStep` end a cycle of waits after a grace time. `leaseTreeOrder` and `liveTempIds` order the leases as a tree.
- d9462a8: A policy for each level of a shared computer, as data: the rack, a host, a virtual machine and a job. `LEVEL_POLICY_SPACE` is the strategy space of the policies `fixed`, `in-order` and `most-room`. `levelProblems` is the config check: it refuses floors or limits over the capacity of a box. `levelReorg` gives the steps that let one share grow, with each shrink before the growth. `@procedures/scheduler` adds `scheduler.levelCheck` and `scheduler.levelReorg`.
- d9462a8: The flat entry of the multiqueue takes a rank of the candidates. This is a PATCH change because the package is before 1.0.0 and the new field is optional.
  
  - `MultiqueueInput` has the new optional field `ranked`. With `true`, the order of the candidates is their rank. The rank then decides in a queue in place of the priority, the warm repository and the age.
  - The overdue rule still goes first. An overdue candidate, and each candidate of a better priority than one of them, goes before the other candidates of its queue.
  - With no `ranked`, each input gives the picks of the last version.
- 17a3214: Nested jobs and no deadlock. A job can run inside a running job (`parent`), and it takes the unused needs of its parent first. A job can state its `claim`. Each start keeps a safe order of the running trees (the rule of the banker). The optional `reservation` rule holds the room of a large job inside a safe order. The new query `explain` gives the reason of each wait, the graph of the waits, its cycles and the stuck jobs.
- d9462a8: The pace of a meter. `pacePlan` gives the count of units that lets an account with a meter last its window. The count goes down when the use is ahead of the pace, and up when it is behind. The readings measure the use of one unit. `paceEvent` gives the count as the capacity of a resource of the engine. `paceProblems` and `PACE_PARAMS` are new exports too. `@procedures/scheduler` adds `scheduler.pace`.
- 8ec1071: The records of the picks. The new function `recordTick` gives the picks and the state of `tick`, and a record of each pick: the rule that chose the job and the jobs that the pick passed, each with its reasons. The new function `planPicks` gives the plan of a forward run as pick records, with a default horizon of one hour. The new function `comparePlans` gives the change of each job between two plans.
- c0e1826: The machine of a job in a pool of machines. The new function `placeJob(input)` keeps a job at its home when the home has the room. If not, it gives the machine where the job is ready first, with the time to copy its files. A job with a zone does not leave it. The procedure `scheduler.place` gives the same value, with a span, a count, a duration and a log record.
- 175f329: The replay of a real pick history with the multiqueue. This is a PATCH change because the packages are before 1.0.0 and each export is new.
  
  - `multiqueueReplay` of the entry `/multiqueue` gives one pick of the policy for each start of a history. The input has the jobs with their open windows and run lengths, the starts and the runs that go on.
  - Each pick has its wait, the rule that gave it and the mark of a switch to another repository. The starts with no open job are in `idle`.
  - `@procedures/scheduler` adds `scheduler.multiqueueReplay`. Its span and its log record have the counts of the jobs, the starts, the picks of each rule, the switches and the idle starts.
- fdb8aa3: The replay table of the policies. `policyTable(input, policies, registry)` runs each policy on one input with `forwardRun`. Each row has the count of the jobs that start, a summary of the waits, the span of the run and the use of each resource. The package has the new dependency `@mark1russell7/rigor-statistics`.
- 723137a: The run record of `simulate` has the new field `starts`: the day at which a worker took each job. A reader gets the wait of a job or of a queue from it. The option `keepRuns` gives the record.
- d04f048: The policies of a scenario as a strategy space. `SCENARIO_POLICY_SPACE` has one option for each policy of a scenario (`multiqueue`, `priority`, `cost-of-delay`, `due-date`, `fair-share` and `worth-per-token`), with the range and the default of each param. The new function `parseScenarioPolicy` reads the policy block of a scenario document, and the config check of the space decides if the block is good. `scenarioPolicyOf` turns a config of a search back into a policy block. `scenarioPolicyConfig` gives the config of a block, and `isScenarioPolicyId` tells the id of a policy.
- 031fa82: The share policies and backfill. The registry `POLICIES` has five more policies: `fair-share` (with decayed usage and the param `halfLifeMs`), `stride` (with the param `windowMs`), `lottery` (seeded draws by share) and `drf` (dominant resource fairness). Each one reads the tree of queues and the shares, and keeps no state between ticks. `backfill` is EASY backfill: the first job that cannot start gets a reservation at its shadow time, and a later job starts only when its estimate ends before that time or fits in the extra room.
  
  The view of a policy has two new optional fields: `blocked`, the jobs that cannot start, and `needed`, the jobs that a running job waits for. A view without them stays good.
- 9f5a470: The simulator. The new entry `@mark1russell7/scheduler/simulate` runs a seeded Monte Carlo of a policy over the dependency graph of the jobs, with the tick of the engine on a clock.
  
  - The input is data: jobs with dependencies, a value for each day after the ship and an optional group, a lognormal size law for each size class, workers as a count or as counts by day, a review stage with fix rounds, speedup edges, streams of new jobs, a horizon and a policy.
  - `simulate(input)` gives the value curve with p10, p50 and p90 bands, its velocity and acceleration, the value volume, the finish of each group at p50 and p80, the critical index and the worth of each job, and a record of the runs with the content hash of the input.
  - `compareSimulations(input, policies)` runs each policy on the same seeds and gives the paired difference of each volume from the first policy.
  - `fitSizeLaws`, `simulationProblems`, `simulationSeeds`, `withPriorities`, `costOfDelayScores` and `worthScores` are new exports of the entry too.
  
  The package has the new dependency `@mark1russell7/rigor-statistics`. Before 1.0.0, a new feature raises PATCH.
- 232a083: The record of a simulation holds its result, and a replay checks it. The field `record` of `simulate` now has the bands of the curve (`curve`), the value volume (`volume`) and the worth of each job (`worth`), next to the content hash of the input, the policy and the seeds. It is plain JSON data.
  
  - `replaySimulation(record, input)` is new in the entry `@mark1russell7/scheduler/simulate`. It runs the input again and checks that the new record is the same. A record that went through JSON text gives the same answer.
  - When the input does not have the hash of the record, no run is done and `problems` tells it. When a field differs, `problems` names the field.
  
  Before 1.0.0, a new feature raises PATCH.
- 7552a43: The single-queue policies. The registry `POLICIES` has five more policies: `fifo`, `strict-priority` (with aging), `shortest-job`, `shortest-remaining` and `earliest-deadline`. Each policy is data with typed params, and each one is an option of the policy space. A tie goes to the earlier `since`, and then to the lower id.
  
  A job has the new optional field `deadline`. A state without it stays good. The new function `sizeRemaining` gives a quantile of the rest of a size after a done part.
- 0d36742: The state of a plan at a time. The new function `stateAt(plan, at)` gives the place of each job: `backlog`, `queue`, `worker` or `done`. Each job is in exactly one place, and its places go in that order. `placeAt` and `JOB_PLACES` are new exports too. The new entry `@mark1russell7/scheduler/state-at` has only these functions, for a page in a browser. Each pick of `planPicks` has the new field `since`: the time from which the job can start. The plan has the new field `running`: the jobs that run at the start.
- d9462a8: The other policies of a forward plan. The policies `priority-order`, `score-order` and `due-order` keep the order of the state in a tie. `Job.score` is a new optional field, and `score-order` reads it. `QueueTree.last` names the queue of a last tier: its jobs start only when no other queue gives a pick. `withLastTier` gives this tier to a policy of a host. A queue can have the flag `first`. A pick of the multiqueue has the field `tier`: `urgent`, `overdue` or `share`. A level of a pick has it only for `urgent` and `overdue`, so the stored histories do not change. `scenarioRun` gives the policy of the engine and the tree of queues for the policy of a scenario. `@procedures/scheduler` adds `scheduler.scenarioRun`.
- d9462a8: The topology policy space and its cost model, in the new entry `@mark1russell7/scheduler/topology`.
  
  - `TOPOLOGY_SPACE` is a strategy space of the ways to put work items into model sessions. It has eight axes with closed sets of values, the constraints between them and the presets `T1` to `T9`.
  - `episodeCost` gives the cost of the calls of one episode with a compaction cycle. The weights of the tokens are an input, so the cost is in each unit.
  - `continueCost`, `clearCost`, `freshCost`, `forkCost` and `resumeCost` give the cost of one item for each context policy. `contextChoice` gives the policy of the rule, and `freshClosedForm` gives the closed form of a fresh worker against continue.
  - `pairMergeUpsPerHour`, `countPairMergeUps` and `prCiDollars` give the coordination cost. `workerLimits` gives the workers of the demand, the plan pool, the CI money, the starts and the memory.
  - `simulateTopologies` runs each topology on the same items and draws. It gives the cost, the finish, the workers and the peaks with bands. Its record has the canonical hash of the input and of the output.
  
  The new procedures `scheduler.topology` and `scheduler.contextChoice` give the same values, with a span, metrics and a log record for each call.
  
  Before 1.0.0, a new feature raises PATCH.

## 0.1.0

### Minor Changes

- 83cdb0b: The first version of `@mark1russell7/scheduler`: one scheduler engine as data. A state has resources with a capacity, a tree of queues with shares, and jobs with needs and dependencies. A policy is data. One pure tick gives the picks, and a replay gives a pick history again. The first policy is the multiqueue, and the entry `./multiqueue` has its flat form.
  
  The flat multiqueue differs from the fleet copy in two places. The names are `multiqueueTargets`, `MultiqueueCandidate` and `MultiqueuePick`. A queue id such as `constructor` now gets its target: the fleet copy gave it no number.
