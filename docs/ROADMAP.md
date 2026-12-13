# Roadmap

This file is the plan of scheduler. The Status page of the site reads it, and the tracker of the project mirrors it.

| ID | Item | Status | Summary |
| --- | --- | --- | --- |
| R1 | The first package | done | The package `@mark1russell7/scheduler` has the core: resources, a tree of queues with shares, jobs, policies as data, one pure tick and the replay. Its first policy is the multiqueue. |
| R2 | The first npm release | done | The version 0.1.0 of `@mark1russell7/scheduler` is on npm. The next versions come from the changesets through the release workflow. |
| R3 | The first user of the flat entry | open | The first user of the multiqueue replaces its local copy with an import of `@mark1russell7/scheduler/multiqueue`. Its own parity test stays as it is. |
| R4 | The simulator | open | A Monte Carlo over the dependency graph, with the forward run (R18) and seeded draws of the sizes. It gives the value curve with bands, its velocity and acceleration, and the worth of each item: one pass with the item and one pass without it. Seeds come from `@mark1russell7/rigor-generators`, and fits come from `@mark1russell7/rigor-statistics`. |
| R5 | More policies | open | In the package: `fifo` (first in, first out), `strict-priority` (with aging), `shortest-job` and `shortest-remaining` (from the law of the sizes), and `earliest-deadline`. The share policies `fair-share` (with decayed usage), `stride`, `lottery` (seeded draws) and `drf` (dominant resource fairness) read the tree and the shares. `backfill` is EASY backfill, with a reservation for the head job and estimates from the law of the sizes. A property test holds a safe order and the liveness for each policy of the registry. Next: gang start, which needs a group of jobs in the model. Then the hybrids, as combinator terms of the strategy space. The first implementation of the forward plan also has the cost of delay over the size, and a last tier for jobs with no queue. Each policy is one more option of the policy space. |
| R6 | The search over policies | open | A search over the policy space with `@mark1russell7/strategy-search`. The simulator gives the score of each policy. R4 comes first. |
| R7 | A reservation for a large job | done | A job of the top level that waited too long and cannot start holds the room of its claim from the other jobs of the top level. A nested job and a job that a running job waits for do not wait for it, so the reservation keeps a safe order. |
| R8 | Resources with a refill | open | A resource that a job uses up: the tokens of an account, paid minutes. A refill rule as data gives the amount back at each window. |
| R9 | The load by amount | open | The load of a queue as the amount of a resource that its jobs hold. At this time, the load is the count of the jobs. |
| R10 | A cancel event | open | An event that removes a job that waits. The check tells which jobs depend on it. |
| R11 | A prune of the ended records | open | An event that removes the old ended records. It keeps each record that a waiting job or the window of the service reads. |
| R12 | The explain query | done | `explain` gives the reason that each waiting job does not start, the graph of the waits, its cycles and the stuck jobs. |
| R13 | The speed of a large backlog | open | An index of the ready jobs for a tick of many thousands of jobs, with a speed gate through `@mark1russell7/rigor-bench`. |
| R14 | The demo site | open | Replace the first site with a live demo: a tree of queues, the picks of each tick and the replay of a history. |
| R15 | Nested jobs and no deadlock | done | A job can run inside a running job, and it takes the unused needs of its parent first. Each job has a claim. Each start keeps a safe order (the rule of the banker). A property test shows that each job of a load with true claims starts and ends. |
| R16 | The first user of the safe order | open | The broker of headroom moves onto this core, so its leases do not deadlock. |
| R17 | The procedures and the telemetry of the engine | open | A `@procedures` wrapper package gives the tick, the replay, the explain query and the forward run as procedures. Each call has a span, metrics and log records through `@mark1russell7/otel-ts`. The core stays pure. |
| R18 | The forward run | done | `forwardRun` runs a policy forward on a clock from a start to a horizon. Worker lanes are the units of a resource, the jobs that run at the start end at their planned ends, and the sizes are laws: a quantile or one seeded draw. A record of the first implementation of the forward plan holds each pick, lane, start and end. |
| R19 | Nested jobs in the forward run | open | The forward run refuses nested jobs today. A parent ends at its planned end or at the end of its last nested job, and a nested job takes no lane of its own. |
| R20 | The first user of the forward run | open | The first user of the forward plan replaces its local copy with `forwardRun`. A parity test on its live input stays. R5 comes first for its other policies. |
