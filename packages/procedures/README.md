# @procedures/scheduler

The engine of [`@mark1russell7/scheduler`](https://github.com/mark1russell7/scheduler/tree/main/packages/scheduler) as procedures of `@procedures/client`. One typed call operates in process, over HTTP, over WebSocket, from a CLI and as an MCP tool.

Each procedure uses the plain function of the engine, and the engine stays pure. Thus the same input gives the same output. The procedures declare no effect.

The package is not on npm at this time: `"private": true` in its `package.json` holds the first publish. In this repository, use it with `workspace:*`. Remove that line for the first publish, which a person does.

## The procedures

| Procedure | Input | Output |
| --- | --- | --- |
| `scheduler.tick` | `state`, `policy`, `now` | The picks of one tick and the next state: the value of `tick`. |
| `scheduler.replay` | `state`, `policy`, `events` | The pick history of the events and the last state: the value of `replay`. |
| `scheduler.prune` | `state`, `policy`, `now` and an optional `keep`: the ids of jobs that keep their records | The state without the ended records that no later tick reads, the count of the removed records, and the event for the history: the value of `pruneEnded`. |
| `scheduler.explain` | `state`, `now` and an optional `policy` | The reason of each wait, the graph of the waits and its cycles: the value of `explain`. |
| `scheduler.forward` | `state`, `policy`, `start`, `horizonMs` and the options of `ForwardInput` | The planned start and end of each job: the value of `forwardRun`. |
| `scheduler.picks` | `state`, `policy`, `now` | The picks and the state of a tick, and the record of each pick: the value of `recordTick`. |
| `scheduler.plan` | The input of `scheduler.forward`, with an optional `horizonMs` | The plan of the next hour as pick records: the value of `planPicks`. |
| `scheduler.compare` | `base`, `other`: two plans, or rows with the job, the rank, the worker and the times | The change of each job between the two plans: the value of `comparePlans`. |
| `scheduler.state` | `plan`: a plan, `at`: a time | The place of each job of the plan at the time, and the count of each place: the value of `stateAt`. |
| `scheduler.place` | `job`: its home, needs and an optional zone, `machines`: the room and the times of each machine | The machine of the job, the rule that chose it and the state of each machine: the value of `placeJob`. |
| `scheduler.table` | The input of `scheduler.forward`, with a list `policies` in place of `policy` | For each policy, the started jobs, the waits and the use of each resource: the value of `policyTable`. |
| `scheduler.scenarioPolicy` | `policy`: the policy block of a scenario | The policy with each param, the id and the problems of the block: the value of `parseScenarioPolicy`. A bad block is not an error: the call gives its problems. |
| `scheduler.contextPlan` | `calls`, `weights`, `live`, `cacheLifeMinutes`, and an optional `session`, `clear`, `fresh`, `fork` and `compaction` | The cost of each context policy for one job and the policy with the lowest cost: the value of `contextPlan` of the entry `/context`. |
| `scheduler.affinity` | `candidates`, `session`, `weights`, `spread` and an optional `window` | The candidates in the order of the affinity term, with the gain of each: the value of `affinityOrder`. |
| `scheduler.parents` | `jobs`, `weights`, `spread`, `fileTokens`, and an optional `tokens`, `minShared` and `budget` | The groups of jobs that share files, with the context, the gain and the decision of a parent: the value of `parentPlans`. |
| `scheduler.topology` | The input of `simulateTopologies`: the items, the laws of the calls, the topologies, the units, the context terms, the speed, the limits, the runs and the seed | For each topology, the cost in each unit with bands, the workers, the finish, the peaks and the CI money, and a record with the canonical hashes: the value of `simulateTopologies`. |
| `scheduler.contextChoice` | `calls`, `context`, `weights` and the optional `options` of `contextChoice` | The cost of each context policy for one item and the choice of the rule: the value of `contextChoice`. |
| `scheduler.pace` | `window`, `now`, `readings`, `units` and an optional `rule` | The count of units that lets an account with a meter last its window: the value of `pacePlan`. |
| `scheduler.pool` | `accounts`, `now`, `budget`, `pace`, and an optional `horizonMs`, `weekMs` and `slackMs` | The capacity that is left in the weekly windows of the accounts, and the time at which it is empty: the value of `poolOf`. |
| `scheduler.poolAccounts` | `readings`, `now`, and an optional `lastUse`, `keepMs` and `weekMs` | `accounts`: the value of `accountsFromReadings`. It is an input of `scheduler.pool`. |
| `scheduler.planValue` | `shipped`: the end and the value of each job, `start`, `days` | The value curve of a plan, its velocity and its acceleration: the value of `planValue`. |
| `scheduler.slope` | `series`, and the optional `window` | `slope`: the change for each step over the window, the value of the function `slope`. The slope of a value curve is its velocity. |
| `scheduler.levelCheck` | `policies` and `boxes` | The problems of a tree of boxes: the value of `levelProblems`. An empty list is a good tree. |
| `scheduler.levelReorg` | `tree` and `ask` | The steps that let one share of a box grow: the value of `levelReorg`. |
| `scheduler.scenarioRun` | `policy`: the policy that `scheduler.scenarioPolicy` gives, `tree`: the tree of the queues | The policy of the engine and the tree of queues for `scheduler.forward`: the value of `scenarioRun`. |
| `scheduler.scenarioScores` | `score`: the id of a score, `jobs`: each job with the facts of the formula | The formula, and the score of each job: the value of `scenarioScore`. |
| `scheduler.multiqueue` | The input of `multiqueueOrder`: `queues`, `spill`, `candidates`, `claims`, `warm`, `now`, `agingMs`, the optional `ranked`, `served` and `overdue`, and an optional `limit` | `picks`: the value of `multiqueueOrder`. The `tier` of each pick is `urgent`, `overdue` or `share`. |
| `scheduler.multiqueueReplay` | The input of `multiqueueReplay`: `queues`, `spill`, `jobs`, `starts`, `agingMs`, `servedMs`, and the optional `running` and `overdue` | `picks` and `idle`: the value of `multiqueueReplay`. Each start of the history gets one pick, or it is in `idle`. |
| `scheduler.worth` | `items`, and an optional `horizonDays`, `options` and `detail` | The worth of each item over a graph of impacts: the value of `worthOf` of the entry `/worth`. With `detail`, it also has the paths of one item and the edges that come in to it. |
| `scheduler.simulate` | The input of `simulate`: `jobs`, `sizes`, `workers`, `horizonDays`, `policy`, `runs`, `seed` and the optional parts | The value curve with bands, the finish of each group, the critical index, the worth of each job and a record: the value of `simulate` of the entry `/simulate`. |
| `scheduler.simulateCompare` | The input of `scheduler.simulate`, with `policies` (each with a `label` and a `policy`) in place of `policy` | `rows`: the value of `compareSimulations`. Each row has the paired difference of its value volume from the first policy. |
| `scheduler.simulateSpeedups` | The input of `scheduler.simulate`, and `variants`: each with a `label` and its own `speedups` | `base`: the value of `simulate`. `rows`: the value volume of each variant and its paired difference from the base. Each variant shares the first part of each run: the value of `simulateSpeedups`. |
| `scheduler.simulateReplay` | `record`: the record of a simulation, `input`: its input | `same`, the new record and the fields that differ: the value of `replaySimulation`. |
| `scheduler.sizeFit` | `records`: the class and the days of each measured job | `laws` and `skipped`: the value of `fitSizeLaws`. The laws are a good value of `sizes` in `scheduler.simulate`. |
| `scheduler.load` | The input of `runLoad`: `resources`, `resource`, `tree`, `streams`, `policy`, `horizonMs`, `seed` and the optional parts | The record of each job, the samples and the score of one policy on a seeded stream of jobs: the value of `runLoad` of the entry `/load`. |
| `scheduler.loadCompare` | The input of `scheduler.load`, with `policies` (each with a `label`, a `policy` and an optional `reservation`) in place of `policy` | `rows`: the score of each policy on the same jobs, the value of `compareLoads`. |

Each time of the engine is in milliseconds, and each time of the simulator is in days. Each one comes from the input, because the engine has no clock.

## Example

```ts
import { emptyState, type SchedulerState, type TickResult } from "@mark1russell7/scheduler";
import { Client, createRegistry, LocalTransport } from "@procedures/client";
import { schedulerModule } from "@procedures/scheduler";

const tree = { queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null };
const job = { queue: "build", size: 1, needs: { workers: 1 }, deps: [], priority: 1, affinity: null, since: 0 };
const state: SchedulerState = { ...emptyState(tree, [{ id: "workers", capacity: 1 }]), waiting: [{ ...job, id: "b1" }, { ...job, id: "b2" }] };

const client = new Client({ transport: new LocalTransport({ registry: createRegistry(schedulerModule) }) });
const result = await client.call<unknown, TickResult>({ service: "scheduler", operation: "tick" }, { state, policy: { kind: "multiqueue" }, now: 0 });
// result.picks has one pick: the job b1
```

The import of the package registers nothing. The import of `@procedures/scheduler/register` adds the procedures to the global registry.

## Errors

A bad input gives an `InvocationError` with the code `VALIDATION_ERROR`:

- The schema refuses an input with a bad shape before the engine runs. Such a call has no signal of this package.
- The engine refuses a bad value, for example a policy that it does not know. The error has the message of the engine.

## Telemetry

Each call that reaches the engine gives these signals. The scope of each one is `@procedures/scheduler`:

| Signal | Name | Content |
| --- | --- | --- |
| Span | `scheduler.tick engine` | It is a child of the span of the call. It has the policy id and the counts of the jobs, the events, the picks, the passed jobs and the changes. |
| Counter | `scheduler.calls` | The rate of the calls. A failed call has the attribute `error.type`, so the counter also gives the errors. |
| Histogram | `scheduler.call.duration` | The time of the engine, in seconds. |
| Log record | `scheduler.tick is complete` | The level is INFO, or ERROR with the error record for a failed call. |

The metrics have three attributes: `scheduler.procedure`, `scheduler.policy` and `error.type`. A good call writes no text of its input.

The policy id in `scheduler.policy` is the kind of the policy, for example `fifo`. A kind that the package does not know has the id `_OTHER`, so the metrics keep a low cardinality. A call with no policy has no policy id. The span and the log record of `scheduler.table` have the list of the ids of its policies, and its metric points have no policy id.

The span and the log record of `scheduler.scenarioPolicy` have the count of the problems of the block in `scheduler.problems`, and no policy id. The span and the log record of `scheduler.topology` have the counts of the items, the topologies, the runs and the rows. Those of `scheduler.contextChoice` have the calls of the item and the count of the policies. The counts of a pick record and a plan are numbers only. The signals of a failed call have the message of the engine, and that message can name a job or a queue.

The calls that give picks also count the loans of room. `scheduler.loans.given` is the count of the starts with a loan. `scheduler.loans.ended` is the count of the loans that ended, and `scheduler.loans.stopped` is the count of those that stopped their job. `scheduler.plan` has only the first count, and `scheduler.load` has the first and the last.

The span and the log record of `scheduler.place` have three counts: the machines, those with the room and those that cannot take the job. `scheduler.jobs.moved` is 1 when the job leaves its home, and `scheduler.jobs.unplaced` is 1 when it has no machine. No signal of a good call holds the id of a machine.

The span and the log record of `scheduler.prune` have the policy id. They have the count of the ended records of the input and the count of the removed records. No signal of a good call holds the id of a job.

The procedures of the context plan have no policy id. The span and the log record of `scheduler.contextPlan` have the calls and the count of the policies. They also have the index of the choice in `CONTEXT_POLICIES` and the margin. Those of `scheduler.affinity` have the count of the candidates and of the moved candidates. Those of `scheduler.parents` have the count of the jobs, of the groups and of the groups with a parent.

Those of `scheduler.levelCheck` and `scheduler.levelReorg` have the counts of the boxes, the shares, the problems and the steps. They have no id of a box or a share.

The span and the log record of `scheduler.pace` have the count of the readings, the count of the units, the use and the lead. Those of `scheduler.scenarioRun` have the count of the top queues and of the params, and no policy id. Those of `scheduler.scenarioScores` have the count of the jobs and the count of the scores of 0.

The span and the log record of `scheduler.pool` have the counts of the accounts and of the unknown accounts. They also have the capacity and the tokens that are left. `scheduler.pool.empty` is 1 when the pool is empty inside the horizon. Those of `scheduler.poolAccounts` have the counts of the readings and the accounts. Those of `scheduler.planValue` have the count of the jobs, the days and the total value. Those of `scheduler.slope` have the count of the entries and the window. No signal of a good call holds the id of an account.

The span and the log record of `scheduler.multiqueue` have the policy id `multiqueue`. They have the count of the queues, of the first queues, of the candidates and of the picks. The counts `scheduler.picks.urgent`, `scheduler.picks.overdue` and `scheduler.picks.share` tell the rule that gave the picks. No signal of a good call holds the id of a queue or a candidate.

Those of `scheduler.multiqueueReplay` have the same policy id. They have the count of the queues, the jobs, the starts and the picks of each rule. The count `scheduler.picks.switched` tells how many times a worker changed its repository, and `scheduler.starts.idle` tells the starts with no pick.

The span and the log record of `scheduler.worth` have the counts of the items and the edges, and no policy id. The count `scheduler.worth.steps` tells the steps of the iteration. `scheduler.worth.converged` is 1 when the iteration came to its end, and `scheduler.worth.capped` counts the items at the limit. No signal of a good call holds the ref of an item.

The span and the log record of the simulator procedures have the counts of the jobs, the runs and the streams of new jobs. `scheduler.jobs.valued` is the count of the jobs with a worth. `scheduler.replay.same` is 1 when the replay gives the same record. Those of `scheduler.simulateCompare` have the list of the policy ids. Those of `scheduler.simulateSpeedups` have the count of the variants. `scheduler.runs.equal` is the count of the runs in which a variant has the answer of the base. Those of `scheduler.sizeFit` have the counts of the sizes and the classes, and no policy id. No signal of a good call holds the id of a job, a group or a size class.

The span and the log record of `scheduler.load` have the policy id, the hours and the counts of the streams and the jobs. They also have the count of the jobs that wait at the end and of the refused jobs. Those of `scheduler.loadCompare` have the list of the policy ids. No signal of a good call holds the id of a queue, a stream or a kind.

The package registers no provider. A host starts OpenTelemetry, for example with `@mark1russell7/otel-ts/node`. With no provider, the signals do nothing.

## What the tests prove

- Each procedure gives the value of the plain function, on examples and on 100 seeded states with 8 policies and 6 laws of sizes.
- `scheduler.multiqueue` gives the picks of `multiqueueOrder` on 300 seeded inputs with first queues, ranks, tiers and limits.
- `scheduler.topology` gives one row for each preset `T1` to `T9`, and the same seed gives the same record.
- Each schema takes a document with each of its fields, and refuses a wrong value at each place of that document.
- Each description of a field and of a procedure has a text for the client.
- Each call gives one span, one point of each metric and one log record, in the trace of the caller. Without the span, the test fails.
- Each signal of a call with a policy has the policy id. Without the policy id on the span, 16 tests fail.
- The propagation gate passes for a call of each procedure over a message port. The copy of the gate that loses the context fails.

## Limits

- To compare many lists of speedup edges, call `scheduler.simulateSpeedups` one time. One call of `scheduler.simulate` for each list does the shared part again.
- A simulation holds the thread until its end. Its time grows with the runs, with the jobs and with the list `worthOf`: each job of that list costs two runs for each seed. With no list, each job gets a worth. A host with a server gives an empty list, or it runs the call in a worker thread.
- A call takes the policies of the package. A policy of a host, for example a hybrid policy, needs a registry of functions, and JSON cannot hold a function.
- A call does not use `stateProblems`, because `explain` also answers for a state with a cycle of waits. A host checks a state from a source that it does not trust.
