# Roadmap

This file is the plan of scheduler. The Status page of the site reads it, and the tracker of the project mirrors it.

| ID | Item | Status | Summary |
| --- | --- | --- | --- |
| R1 | The first package | done | The package `@mark1russell7/scheduler` has the core: resources, a tree of queues with shares, jobs, policies as data, one pure tick and the replay. Its first policy is the multiqueue. |
| R2 | The first npm release | waiting | The changeset of the package gives the version 0.1.0 in the version pull request. The owner of the npm work then publishes it with the bootstrap of a new package. Other repositories cannot import the package before that. |
| R3 | The first user of the flat entry | blocked | The first user of the multiqueue replaces its local copy with an import of `@mark1russell7/scheduler/multiqueue`. Its own parity test stays as it is. R2 blocks this item. |
| R4 | The simulator | open | A Monte Carlo over the dependency graph. It gives the value curve with bands, its velocity and acceleration, and the worth of each item: one pass with the item and one pass without it. Seeds come from `@mark1russell7/rigor-generators`, and fits come from `@mark1russell7/rigor-statistics`. |
| R5 | More policies | open | First in, first out. Strict priority. The shortest job first, from the law of the sizes. Each policy is one more option of the policy space. |
| R6 | The search over policies | open | A search over the policy space with `@mark1russell7/strategy-search`. The simulator gives the score of each policy. R4 comes first. |
| R7 | A reservation for a large job | open | At this time, a job that does not fit stays in its queue while smaller jobs start. A reservation holds free amounts for a large job that waited too long. |
| R8 | Resources with a refill | open | A resource that a job uses up: the tokens of an account, paid minutes. A refill rule as data gives the amount back at each window. |
| R9 | The load by amount | open | The load of a queue as the amount of a resource that its jobs hold. At this time, the load is the count of the jobs. |
| R10 | A cancel event | open | An event that removes a job that waits. The check tells which jobs depend on it. |
| R11 | A prune of the ended records | open | An event that removes the old ended records. It keeps each record that a waiting job or the window of the service reads. |
| R12 | The explain query | open | The reason that each waiting job does not start: an open dependency, a need that does not fit, or the share of its queue. |
| R13 | The speed of a large backlog | open | An index of the ready jobs for a tick of many thousands of jobs, with a speed gate through `@mark1russell7/rigor-bench`. |
| R14 | The demo site | open | Replace the first site with a live demo: a tree of queues, the picks of each tick and the replay of a history. |
