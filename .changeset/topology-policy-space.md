---
"@mark1russell7/scheduler": patch
"@procedures/scheduler": patch
---

The topology policy space and its cost model, in the new entry `@mark1russell7/scheduler/topology`.

- `TOPOLOGY_SPACE` is a strategy space of the ways to put work items into model sessions. It has eight axes with closed sets of values, the constraints between them and the presets `T1` to `T9`.
- `episodeCost` gives the cost of the calls of one episode with a compaction cycle. The weights of the tokens are an input, so the cost is in each unit.
- `continueCost`, `clearCost`, `freshCost`, `forkCost` and `resumeCost` give the cost of one item for each context policy. `contextChoice` gives the policy of the rule, and `freshClosedForm` gives the closed form of a fresh worker against continue.
- `pairMergeUpsPerHour`, `countPairMergeUps` and `prCiDollars` give the coordination cost. `workerLimits` gives the workers of the demand, the plan pool, the CI money, the starts and the memory.
- `simulateTopologies` runs each topology on the same items and draws. It gives the cost, the finish, the workers and the peaks with bands. Its record has the canonical hash of the input and of the output.

The new procedures `scheduler.topology` and `scheduler.contextChoice` give the same values, with a span, metrics and a log record for each call.

Before 1.0.0, a new feature raises PATCH.
