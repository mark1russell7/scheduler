---
"@mark1russell7/scheduler": patch
---

The simulator. The new entry `@mark1russell7/scheduler/simulate` runs a seeded Monte Carlo of a policy over the dependency graph of the jobs, with the tick of the engine on a clock.

- The input is data: jobs with dependencies, a value for each day after the ship and an optional group, a lognormal size law for each size class, workers as a count or as counts by day, a review stage with fix rounds, speedup edges, streams of new jobs, a horizon and a policy.
- `simulate(input)` gives the value curve with p10, p50 and p90 bands, its velocity and acceleration, the value volume, the finish of each group at p50 and p80, the critical index and the worth of each job, and a record of the runs with the content hash of the input.
- `compareSimulations(input, policies)` runs each policy on the same seeds and gives the paired difference of each volume from the first policy.
- `fitSizeLaws`, `simulationProblems`, `simulationSeeds`, `withPriorities`, `costOfDelayScores` and `worthScores` are new exports of the entry too.

The package has the new dependency `@mark1russell7/rigor-statistics`. Before 1.0.0, a new feature raises PATCH.
