# @mark1russell7/scheduler

One scheduler engine as data. It decides which jobs start next on shared resources.

The engine is one pure function. It reads no clock, it does no I/O, and it draws only from a seed of the state. Thus the same inputs give the same picks, and a recorded history replays pick for pick.

The package is on npm. In this repository, use it with `workspace:*`.

## What the package gives

- **Resources.** Each resource has a capacity: workers, the tokens of an account, minutes, megabytes of memory.
- **A tree of queues with shares.** A queue holds jobs, or it holds child queues. Each queue has a share of its level.
- **Jobs.** Each job has a size, needs, dependencies, a priority, an affinity key and an optional deadline. A job can run inside a running job.
- **No deadlock.** Each start keeps a safe order of the running jobs, from the claim of each job.
- **Groups of jobs.** The waiting jobs of a group start in the same tick, or no job of the group starts.
- **Loans of room.** A short job can run for a limited time in the room that other jobs hold and do not use. The tick takes the room back.
- **A reserve for a forced start.** A job can use an amount of a resource above the capacity. No other job gets that amount.
- **Policies as data.** A policy is a record with a kind and params. A registry gives the pure function of each kind.
- **One pure tick.** `tick(state, policy, now)` gives the picks and the next state.
- **A replay.** `replay(state, policy, events)` gives the pick history of a list of events.
- **The explain query.** `explain(state, now)` gives the reason of each wait, the graph of the waits and its cycles.
- **The forward run.** `forwardRun(input)` runs a policy forward on a clock to a horizon, on worker lanes, with the sizes as laws.
- **The grants of a lease tree.** The entry `/lease-tree` gives the room of a tree of leases, the draw of an inner lease and the end of a cycle of waits.
- **The simulator.** The entry `/simulate` runs a seeded Monte Carlo of a policy. It gives the value curve with bands and the worth of each job.
- **The worth of an item.** The entry `/worth` gives the worth of each item over a graph of impacts. It is the value of the item and the value that it brings forward in other items.
- **The context plan.** The entry `/context` gives the cost of continue, resume, clear, fork and fresh for one job. It also gives the affinity term of a pick and the rule of a parent session.
- **The replay table.** `policyTable(input, policies)` gives the waits and the use of each resource for each policy on one input.
- **The records of the picks.** `recordTick` gives the rule of each pick and the jobs that it passed. `planPicks` gives the plan of the next hour as pick records.
- **The state of a plan at a time.** `stateAt(plan, at)` gives the place of each job: in the backlog, in its queue, on its worker or done.
- **The machine of a job.** `placeJob(input)` gives the machine of a pool where a job starts first. The copy of its files counts.
- **The multiqueue policy.** It is the first policy: each queue gets its share of the workers.
- **The single-queue policies.** First in first out, strict priority with aging, the shortest job first, the shortest remaining time and the earliest deadline first.
- **The share policies.** Fair share with decayed usage, stride, lottery and dominant resource fairness. Each one reads the tree of queues and the shares.
- **The backfill policies.** EASY backfill gives a reservation to the first job that cannot start. Conservative backfill gives a reservation to each waiting job.
- **The lease queue policy.** It gives the grants of a lease broker: an urgent tier, aging in steps, and a hold for the first job of the queue.
- **A policy for each level.** The rack, a host, a virtual machine and a job each have a policy as data. A config check refuses a tree that can break the sum of a box.
- **Hybrid policies.** A term of the combinators `sequence`, `fallback`, `portfolio` and `dispatch` joins policies into one policy. A term is JSON data.
- **The pool of many accounts.** `poolOf` adds the capacity that is left in the weekly window of each account, and gives the time at which the pool is empty.
- **A seeded load on a shared machine.** `runLoad` runs a policy on bursts of jobs that share memory, and gives the waits and the unused leases.
- **The value of a plan.** `planValue` gives the value curve of one plan, with its velocity and its acceleration.
- **The policies of a scenario.** `SCENARIO_POLICY_SPACE` is a strategy space of the policies that a scenario names. `parseScenarioPolicy` is its config check.

Each value is plain JSON. A host can store a state, a policy, the events and the picks, and read them again.

## Example

Two queues share two workers. The queue `build` has two times the share of the queue `docs`.

```ts
import { emptyState, replay, stateProblems, type Job, type SchedulerEvent } from "@mark1russell7/scheduler";

const tree = { queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null };
const state = emptyState(tree, [{ id: "workers", capacity: 2 }]);

const job = (id: string, queue: string, deps: readonly string[] = []): Job => ({
  id,
  queue,
  size: 1,
  needs: { workers: 1 },
  deps,
  priority: 1,
  affinity: null,
  since: 0,
});

const events: SchedulerEvent[] = [
  { type: "submit", at: 0, job: job("b1", "build") },
  { type: "submit", at: 0, job: job("b2", "build") },
  { type: "submit", at: 0, job: job("d1", "docs") },
  { type: "submit", at: 0, job: job("d2", "docs", ["b1"]) },
  { type: "tick", at: 0 },
  { type: "end", at: 60_000, job: "b1" },
  { type: "tick", at: 60_000 },
];

stateProblems(state); // []
const { picks } = replay(state, { kind: "multiqueue" }, events);
picks.map((pick) => `${pick.tick}: ${pick.job}`); // ["0: b1", "0: d1", "1: b2"]
```

The first tick starts one job of each queue, because each queue is below its target. The job `d2` waits for the end of `b1`. The second tick gives the free worker to `build`, because `docs` has its part already.

## The state

A `SchedulerState` has these parts:

| Part | Content |
| --- | --- |
| `resources` | The resources and the capacity of each. |
| `tree` | The tree of the queues, with the share of each queue and an optional spill queue for each level. The optional field `last` names the queue of the last tier. |
| `waiting` | The jobs that wait. The order of the list decides the last tie of a policy. |
| `running` | The jobs that started, with the time of each start. |
| `ended` | One record for each start that ended: complete, or stopped and back in its queue. |
| `warm` | The affinity keys that are warm. |
| `seed`, `ticks` | The seed of the state and the count of the ticks. A policy that draws gets its seed from them. |
| `reservation` | Optional. The rule of the reservation for a large job: `{ afterMs }`. |
| `lendable` | Optional. The amounts that the running jobs hold and do not use. The host measures them. With no value, no job borrows. |

`stateProblems(state)` gives the problems of a state as a list of sentences. An empty list tells that the state is good. A cycle of dependencies is a problem. A cycle of waits through the parents of nested jobs is a problem too. A group with jobs in two queues or with two parents is a problem, and so is a group that waits for itself.

The size of a job is one number or a law of sizes. A law is a `DistributionSpec` of `@mark1russell7/rigor-generators`, for example the measured sizes of earlier jobs. `sizeQuantile(size, p)` gives a quantile of a size. `sizeRemaining(size, done, p)` gives a quantile of the rest of a size after a done part. The tick does not read the size: it is data for a policy or for a simulator.

The field `deadline` of a job is optional. It is the time at which the job is due. The tick does not read it: it is data for a policy.

The field `score` of a job is optional. It is a rank that the host calculates, for example the cost of delay over the size. A higher score comes first in the policy `score-order`.

## The tick

`tick` asks the policy for one job at a time, and it starts each chosen job at the time `now`. The tick stops when no job can start, or when the policy gives no job. A job can start when these conditions are true:

- Each dependency is complete, and the parent of the job runs.
- The draw of the job fits in the free amount of each resource.
- A safe order of the running jobs remains after the start.
- The reservation of a large job does not hold the room.
- Each other waiting job of the group of the job can start too.

Two optional fields of a job change the second condition: [`reserve`](#a-reserve-for-a-forced-start) and [`loanMs`](#loans-of-room).

A job that cannot start stays in its queue, and the tick continues with the jobs that can start.

## Nested jobs and the safe order

A job with the field `parent` runs inside its parent. It starts only while its parent runs. It takes the unused needs of its parent first, and the rest is its draw from the free amounts. A job of the top level and its nested jobs make one tree.

The field `claim` of a job is the most of each resource that the job and its nested jobs hold together. Give the measured peaks. The default is the needs of the job.

The tick starts a job only when a safe order remains after the start. In a safe order, each tree gets the rest of its claim from the free amounts. It also gets the holds of the trees before it. This is the rule of the banker. With true claims, each job starts and ends after a finite count of ticks, and the jobs do not deadlock.

A claim that is too small can still deadlock. The explain query then shows the cycle.

## The reservation of a large job

With the rule `reservation: { afterMs }`, a job of the top level that waited `afterMs` and cannot start gets the reservation. The job that waited longest gets it. No other job of the top level takes the room of its claim. These jobs do not wait for the reservation:

- a nested job of a running job
- a job that a running job waits for
- a job that needs no resource of the claim of the reserved job.

Thus the reservation keeps a safe order. A job whose claim is above the capacity gets no reservation.

## A reserve for a forced start

A host can keep a part of a resource for a person who forces a start. The capacity does not count that part. The field `reserve` of a job is the amount of each resource above the capacity that the job can use:

```ts
import { emptyState, tick, type Job } from "@mark1russell7/scheduler";

const lease = (id: string, memory: number, extra: Partial<Job> = {}): Job => ({
  id, queue: "leases", size: 60_000, needs: { memory }, deps: [], priority: 0, affinity: null, since: 0, ...extra,
});

const machine = emptyState({ queues: [{ id: "leases", share: 1 }], spill: null }, [{ id: "memory", capacity: 10 }]);
const full = { ...machine, running: [{ job: lease("large", 9), start: 0 }] };
const starts = (job: Job) => tick({ ...full, waiting: [job] }, { kind: "lease-queue" }, 1000).picks.map((pick) => pick.job);

starts(lease("usual", 3)); // []: one unit is free
starts(lease("forced", 3, { reserve: { memory: 2 } })); // ["forced"]
```

- The reserve is a field of the job. No other job reads it, and it does not change the capacity.
- Two forced jobs share the reserve. The amounts of the running jobs count against the capacity and the reserve together.
- A nested job uses the reserve of its top job. It uses its own reserve too when its claim is not above its needs. The larger amount counts.
- A job with a claim above its needs starts only when a safe order remains for that claim. The reserve does not remove this rule.
- A start with a reserve can bring the free amount below 0. Then no job without a reserve takes that resource until the room is there again.

## Loans of room

A running job often holds more room than it uses. A short job can borrow that room for a limited time:

- The host measures the room that no job uses, and gives it with the event `lendable`. A new event replaces the old amounts.
- The field `loanMs` of a job is the longest time of its loan. A job with no `loanMs` does not borrow.
- The policy gives the loan. In the package, only `lease-queue` with the param `loanMaxMs` does so. The default of the param is 0, no loan.
- The pick has the amounts in the field `loan`. The running job has them too, with the time `until` at which the loan ends.

A tick takes the loans back that end before its first pick. The result has each one in `loanEnds`:

| End | Cause | The job |
| --- | --- | --- |
| `returned` | The job fits in the room of its own, and the safe order remains. | It runs on, with no time limit. |
| `expired` | The time `until` came, and the job does not fit. | It stops, and it waits again. |
| `early` | The jobs need the lent room before that time. | It stops, and it waits again. |

- A job that stopped does not borrow again. Its next start is in its own room, so each job starts and ends.
- The state after a stop has the job in its queue, with no `loanMs`. The host must stop the process of the job.
- A job of a group does not borrow, and no job starts inside a job with a loan.
- A nested job that starts can take the room that its parent lent. Then the loan ends in the same tick, after that pick. The field `afterPicks` gives this order.
- Do a tick at the time `until` of each loan. The forward run does so.

A loan does not weaken the safe order. The order holds for the running jobs with no loan, because each loan ends at a known time.

## Groups of jobs

The field `group` of a job is the id of its group. A job with no group starts alone, as before. The waiting jobs of one group are one start, a gang start:

- All the waiting jobs of the group start in the same tick, or no job of the group starts. The rule is in the tick, not in a policy.
- A policy picks a group by any one of its jobs. The tick starts the chosen job first, and then the other jobs of the group in the order of the state.
- Each started job of the group is one pick, with the levels of the choice. So a replay gives the same picks.
- The group starts when each of its waiting jobs has its dependencies complete and its parent running.
- The draw of the group is the sum of the draws of its jobs. A safe order must remain after the start of the whole group.
- The sum of the claims of the group must fit the capacity. Else the group does not start, and the explain query gives the reason `capacity`.
- The jobs of a group are in one queue. They have one parent, or each job is of the top level.
- A group can have running jobs and waiting jobs, for example after a requeue. The waiting jobs then start together.

A group that waits for the end of one of its own jobs cannot start, so `stateProblems` reports it. A submit event that makes such a cycle is refused too. The reservation of a job of a group holds the room of the claims of the whole group. The other jobs of the group do not wait for it. When a running job waits for one job of a group, each job of the group is free of the hold.

## The explain query

`explain(state, now, { policy })` gives these parts:

| Part | Content |
| --- | --- |
| `waits` | The reasons of each waiting job: `dependency`, `parent`, `capacity`, `room`, `safe-order`, `reservation`, `loan`, `group` or `policy`. The reason `group` names the jobs of the group that cannot start. The reason `loan` names the parent that runs on a loan. |
| `starts` | With a policy, the jobs that a tick at `now` starts. |
| `reservation` | The job with the reservation, or `null`. |
| `order`, `unsafe` | The running trees in a safe order, and the trees that no safe order reaches. |
| `edges`, `cycles` | The graph of the waits, and each set of jobs that wait for each other. An edge of the kind `group` goes from a job of a group to a job of the group that cannot start. |
| `stuck` | The jobs that do not start or end in a projection where no new job comes. |

## The forward run

`forwardRun(input)` runs a policy forward from a start time to a horizon. It gives the planned picks of the jobs that wait.

- At each time, the jobs whose planned end is at that time or before end first. Their ends count in the load of their queues.
- Then each free lane takes one pick, in the order of the lanes. A lane keeps the affinity key of its last job warm.
- A group takes one free lane for each of its waiting jobs at the same time. The chosen job takes the first free lane. Each other job takes the free lane with its warm key, or else the next free lane.
- A nested job runs inside its parent. It takes no lane, so it needs 0 of the resource of the lanes, and its pick has the lane `null`.
- A parent ends at its planned end or at the end of its last nested job, the later of the two. With a nested job that does not start, the parent runs to the horizon.
- Then the clock moves to the next planned end. The run stops at the horizon, or when no job waits.
- The duration of a job is the median of its size by default. With `durations: { kind: "draw", seed }`, each job gets one seeded draw from the law of its size.
- The jobs that run at the start hold no lane. They end at their time in `ends`.
- A job can depend on a job outside the state, with its end in `outside`. A dependency on another job that the state does not have does not end in the run.

```ts
import { forwardRun, type ForwardInput, type Job } from "@mark1russell7/scheduler";

const HOUR = 3_600_000;
const job = (id: string, queue: string, size: number, deps: readonly string[] = []): Job => ({
  id,
  queue,
  size,
  needs: { workers: 1 },
  deps,
  priority: 1,
  affinity: null,
  since: 0,
});
const input: ForwardInput = {
  state: {
    resources: [{ id: "workers", capacity: 2 }],
    tree: { queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null },
    waiting: [job("b1", "build", 2), job("b2", "build", 1), job("d1", "docs", 1), job("d2", "docs", 1, ["b1"])],
    running: [],
    ended: [],
    warm: [],
    seed: 0,
    ticks: 0,
  },
  policy: { kind: "multiqueue" },
  start: 0,
  horizonMs: 24 * HOUR,
  unitMs: HOUR,
  lanes: { resource: "workers", lanes: [{ id: "w1" }, { id: "w2" }] },
};

const { picks } = forwardRun(input);
picks.map((pick) => `${pick.lane}: ${pick.job} at ${pick.start / HOUR} h`); // ["w1: b1 at 0 h", "w2: d1 at 0 h", "w2: b2 at 1 h", "w1: d2 at 2 h"]
```

The job `d2` starts when `b1` ends. `forwardProblems(input)` gives the problems of an input. Each job that does not start before the horizon has a reason: `outside`, `late`, `parent` or `horizon`. The reason `parent` tells that the parent of the job does not start.

One lane becomes free at a time, so a stream of single jobs can hold back a group. Give the state a `reservation`, and the group gets its lanes after that time.

## The replay table

`policyTable(input, policies)` runs each policy on the same input with `forwardRun`. It gives one row for each policy:

- `started` and `unplanned`: the count of the jobs that start, and of the jobs that do not start.
- `waits`: the count, the mean, the quantiles `p50` and `p95` and the longest wait, in milliseconds.
- `spanMs`: the time to the last planned end of a job.
- `use`: the part of the capacity of each resource that the jobs hold, as a mean over the span.

The wait of a job starts at its `since`, or at the end of its last dependency. The wait of a nested job does not start before its parent. A job that can start but gets no pick waits to the end of the horizon. Thus a policy that holds a job back does not hide its wait.

With the `input` of the example of the forward run:

```ts
import { policyTable } from "@mark1russell7/scheduler";

const rows = policyTable(input, [{ kind: "multiqueue" }, { kind: "shortest-job" }]);
rows.map((row) => `${row.policy.kind}: ${row.spanMs / HOUR} h, use ${row.use["workers"]?.toFixed(3)}`); // ["multiqueue: 3 h, use 0.833", "shortest-job: 4 h, use 0.625"]
```

In a recorded queue, each job came at its own time. To replay it, give each request an end in `outside`, and let the job depend on the request. For a hybrid policy, add its definition to a registry, and give the registry as the last argument.

The file [`docs/REPLAY-TABLE.md`](https://github.com/mark1russell7/scheduler/blob/main/docs/REPLAY-TABLE.md) has the table of two recorded inputs. One is an hour of memory leases, and one is a plan of a queue of work.

## The records of the picks

A pick record tells why a job starts at its time and on its worker. It has these parts:

| Part | Content |
| --- | --- |
| `job`, `queue`, `tick`, `at` | The job, its queue, the number of the tick and the time of the pick. |
| `worker` | The lane of the pick in a plan, or `null` for a tick with no workers. |
| `rule` | The kind and the params of the policy, the levels of its choice, the job that it chose and the count of the jobs that could start. |
| `passed` | The jobs that waited before the picked job and did not start, from the job that waited longest. |

Each passed job has its reasons. The reason `policy` tells that the job could start, but the policy chose the pick first. The reasons `capacity`, `room`, `safe-order`, `reservation` and `group` tell that the job could not start. They are the reasons of the explain query.

- `recordTick(state, policy, now)` does one tick. Its picks and its state are the picks and the state of `tick`, and it also gives `records`.
- `planPicks(input)` gives the plan of a forward run as pick records. Each record has its rank and its planned end. The default horizon is one hour (`PLAN_HORIZON_MS`).
- `comparePlans(base, other)` gives the change of each job between two plans. A what-if view compares the plan of one policy with the plan of another policy.

```ts
import { comparePlans, planPicks, type PlanInput } from "@mark1russell7/scheduler";

// The input of the forward run of the example above, with no horizon.
const plan = planPicks({ ...input, horizonMs: undefined } satisfies PlanInput);
plan.picks.map((pick) => `${pick.worker}: ${pick.job} (passed ${pick.passed.length})`); // ["w1: b1 (passed 0)", "w2: d1 (passed 1)"]
const fifo = planPicks({ ...input, horizonMs: undefined, policy: { kind: "fifo" } });
comparePlans(plan, fifo).changes.map((change) => `${change.job} ${change.kind}`); // ["b1 same", "d1 dropped", "b2 added"]
```

The plan of one hour starts `b1` and `d1`. The job `b2` starts at 1 h, at the end of the horizon, so the plan does not start it.
The pick of `d1` passed `b2`, because `b2` is before `d1` in the state, and the policy chose `d1` for the share of its queue.
The policy `fifo` starts `b2` in place of `d1`.

Each change has one kind. When more than one kind is true, the first in this table applies:

| Kind | The change of the job |
| --- | --- |
| `added` | Only the other plan starts the job. |
| `dropped` | Only the base plan starts the job. |
| `earlier`, `later` | The job starts earlier or later. |
| `worker` | The job starts at the same time on another worker. |
| `end` | The job has the same start and worker, but another planned end. |
| `order` | The job has the same start, worker and end, but another rank. |
| `same` | The job does not change. |

- `shiftMs` is the move of the start, and `rankShift` is the move of the rank. Both are `null` for an added or a dropped job.
- A plan that is compared with itself has only the kind `same`.
- The changes of the base plan give the order of the other plan.
- The function reads only the job, the rank, the worker and the times of each pick (`ComparedPlan`). Thus a host can give rows of its own.
- A view of only the first `n` picks uses the ranks. A job is in that window when its `rank` is not more than `n`.

## The state of a plan at a time

A view can play a plan forward: it moves a clock from the start of the plan, and it draws the state at each time. `stateAt(plan, at)` gives that state. Each job is in exactly one place, and its places go in this order:

| Place | When |
| --- | --- |
| `backlog` | Before the time `since`: a dependency of the job is not done. A job that the plan does not start stays in the backlog. |
| `queue` | From `since` to the planned start: the job can start, and it waits for a worker. |
| `worker` | From the planned start to the planned end. |
| `done` | From the planned end. |

```ts
import { planPicks, stateAt } from "@mark1russell7/scheduler";

const day = planPicks({ ...input, horizonMs: 24 * 3_600_000 });
[0, 1, 4].map((hour) => stateAt(day, day.start + hour * 3_600_000).counts.done); // [0, 1, 4]
```

- The function reads only the times of the jobs (`JobTimes`). Thus a host can also give rows of its own.
- A plan has no picks after its horizon. After that time, the state shows only the ends of the jobs that run.
- A job that runs at the start is on its worker from its own start, also before the start of the plan.
- A time before the start is fine: each job is in the backlog until its `since`. Only a time that is not a finite number is refused.
- `placeAt(times, at)` gives the place of one job.
- The entry `@mark1russell7/scheduler/state-at` has only these functions, and it imports no module. Thus a page in a browser loads it alone.

## The machine of a job

A pool can have more than one machine, and the files of a job are on one of them: its home. `placeJob(input)` gives the machine of the job:

1. The home wins when it has the room.
2. If not, another machine wins when the job is ready there strictly before it is ready at home. The time to copy the files counts.
3. If no other machine is earlier, the job waits at home.

```ts
import { placeJob } from "@mark1russell7/scheduler";

const placement = placeJob({
  job: { home: "one", needs: { memory: 4 } },
  machines: [
    { id: "one", capacity: { memory: 8 }, free: { memory: 1 }, roomMs: 60_000, copyMs: 0 },
    { id: "two", capacity: { memory: 8 }, free: { memory: 6 }, roomMs: 0, copyMs: 5_000 },
  ],
});
placement.machine; // "two"
placement.cause; // "earlier"
placement.readyMs; // 5000
```

- A job with a `zone` goes only to a machine of that zone. Thus its files do not leave the zone.
- `options` gives the state of each machine: `room`, `wait`, `unknown`, `zone` or `small`.
- A machine with `roomMs: null` has no known time. Such a machine wins only when it is the home and no other machine has a known time.
- The answer takes no room. A host takes the room on the machine, and it asks again when the machine refuses.
- The function reads no clock and no machine. The expected times come from the host, for example from a forward run of each machine.

## Events and the replay

An event is a fact with its time, or a tick:

- `submit` adds a job. It refuses a job that waits for its own end through its parent or its group, because such a job cannot start.
- `end` tells that a job is complete.
- `requeue` stops a job and puts it back in its queue. It refuses a job of a group whose waiting jobs wait for the end of that job.
- `cancel` removes a waiting job. It refuses a job that another job depends on, and it names those jobs. The state keeps no new record.
- `capacity` gives a resource a new capacity.
- `lendable` gives the room that the running jobs hold and do not use. It replaces the amounts of the event before it.
- `warm` changes the list of the warm affinity keys.
- `prune` removes the ended records up to the time `before`. It keeps the records that a job of the state needs, and those of the jobs of `keep`.
- `tick` does one tick.

`applyEvent(state, event)` applies one fact. `replay` applies a list of events and collects the picks of each tick. `pickDifference(expected, actual)` gives the first place where two histories differ, or `null`.

To hold a history, store the first state, the policy, the events and the picks. A later replay of the stored text gives the same picks.

### The prune of the ended records

Each end adds a record to `ended`. A service that runs for months removes the old records, so its state keeps its size:

```ts
const { event, state: next, removed } = pruneEnded({ state, policy, now });
if (event !== null) history.push(event);
```

- `pruneEnded` removes a record only when no later tick of the policy reads it. So the later picks are the same as without the prune.
- The window of the policy decides: `servedWindowMs` for `multiqueue` and `windowMs` for `stride`. Most other policies read no old record.
- `fair-share` reads each record for all time, so `pruneEnded` gives no event for it. A host can apply its own `prune` event, and the shares then lose that usage.
- A new job can depend only on a job of the state. Give the ids of the jobs that later jobs depend on in `keep`.
- After the prune of its record, the id of a job is free again.
- A policy of a host tells its window with `historyMs(params)` in its `PolicyDefinition`. Without it, `pruneEnded` keeps each record.

## Policies

A policy is data: `{ kind: "multiqueue", params: { agingMs: 3_600_000 } }`. A param with no value gets its default. `policyProblems(policy, registry)` gives the problems of a policy.

A host adds its own policy with a `PolicyDefinition`. A definition has a kind, the params with their ranges, and a pure function `next(view, params)`. The function gives one job of `view.ready`, or `null`. Make a registry with `policyRegistry`, and give it to `tick` and `replay`.

The params of the policies are a strategy space of `@mark1russell7/strategy-space`. `policySpace(registry)` gives the space, and each kind of policy is one option of it. Thus the tools of that package check, count, name and sample policies:

```ts
import { POLICIES, policyOf, policySpace } from "@mark1russell7/scheduler";
import { enumerateSpace } from "@mark1russell7/strategy-space";

const space = policySpace(POLICIES);
const policies = enumerateSpace(space, { mode: "sample", n: 30, seed: 7 }).map(policyOf);
```

## The policies of a scenario

A scenario names one policy of a plan of work items: `multiqueue`, `priority`, `cost-of-delay`, `due-date`, `fair-share` or `worth-per-token`. These policies are a strategy space too. `SCENARIO_POLICY_SPACE` has one option for each policy, with the range and the default of each param.

`parseScenarioPolicy(block)` reads the policy block of a scenario document. The config check of the space decides if the block is good. A param that the block leaves out gets its default. A block with a problem gives no policy, so the caller fails closed. `scenarioPolicyOf(config)` turns a config of a search back into a policy block:

```ts
import { SCENARIO_POLICY_SPACE, parseScenarioPolicy, scenarioPolicyOf } from "@mark1russell7/scheduler";
import { enumerateSpace } from "@mark1russell7/strategy-space";

const parsed = parseScenarioPolicy({ id: "multiqueue", params: { agingHours: 6 } });
// parsed.policy is { id: "multiqueue", params: { agingHours: 6, windowHours: 24 } }
const blocks = enumerateSpace(SCENARIO_POLICY_SPACE, { mode: "sample", n: 10, seed: 7 }).map(scenarioPolicyOf);
```

| Policy | Param | Range | Default |
| --- | --- | --- | --- |
| `multiqueue` | `agingHours` | 0 to 8760 | 24 |
| `multiqueue` | `windowHours` | 0 to 8760 | 24 |
| `worth-per-token` | `values` | `priors` or `measured` | `priors` |

`scenarioRun(policy, tree)` gives the policy of the engine and the tree of queues that run the policy of a scenario. Give the two to `forwardRun`, and the plan of a scenario needs no second implementation:

```ts
import { scenarioRun, type QueueTree } from "@mark1russell7/scheduler";

const queues: QueueTree = { queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null, last: "other" };
scenarioRun({ id: "cost-of-delay", params: {} }, queues).policy; // { kind: "score-order" }
scenarioRun({ id: "fair-share", params: {} }, queues).tree.queues.map((queue) => queue.share); // [1, 1]
```

| Policy of the scenario | Policy of the engine | The tree |
| --- | --- | --- |
| `multiqueue` | `multiqueue`, with the times in milliseconds | No change. |
| `fair-share` | `multiqueue`, with no aging and a window of one day | Equal shares and no spill queue. |
| `priority` | `priority-order` | No change. |
| `due-date` | `due-order` | No change. |
| `cost-of-delay`, `worth-per-token` | `score-order`. The caller sets the `score` of each job. | No change. |

The names `cost-of-delay` and `worth-per-token` name a goal, and the caller sets the score. Thus two callers can use one name for two formulas. Each formula has an id of its own in `SCENARIO_SCORES`, so use the id when you tell which score a plan has:

| Score | Formula | Policies |
| --- | --- | --- |
| `value-per-size` | `value / workTime` | `cost-of-delay`, `worth-per-token` |
| `priority-reach-per-size` | `priorityWeight * (1 + dependents) / sizeWeight` | `cost-of-delay` |
| `worth-per-size` | `worth / workTime` | `worth-per-token` |
| `worth-per-used-token` | `worth / tokens` | `worth-per-token` |

- `value` is the value points for each day after the job ships. `worth` is a sum of value points, for example from `worthOf`.
- `workTime` is the median work time, in the same unit for each job. `tokens` is the count of tokens that the job uses.
- `priorityWeight` and `sizeWeight` come from the tables of the caller. `dependents` is the count of the jobs that wait for the job.

`scenarioScore(id, facts)` calculates one score. It throws a `RangeError` when a fact of the formula is not there or is out of its range. The two scores of `cost-of-delay` can give two orders:

```ts
import { scenarioScore } from "@mark1russell7/scheduler";

const gate = { value: 1, workTime: 1, priorityWeight: 8, dependents: 4, sizeWeight: 1 };
const feature = { value: 20, workTime: 1, priorityWeight: 2, dependents: 0, sizeWeight: 1 };
[gate, feature].map((job) => scenarioScore("value-per-size", job)); // [1, 20]
[gate, feature].map((job) => scenarioScore("priority-reach-per-size", job)); // [40, 2]
```

## The pace of a meter

An account has a meter that goes from 0 to 100 points in a window, for example a week. `pacePlan` gives the count of units that can run at once, so that the account lasts its window. The count is the capacity of a resource of the engine, and no caller counts again:

```ts
import { paceEvent, pacePlan } from "@mark1russell7/scheduler";

const HOUR = 3_600_000;
const readings = [{ at: 0, used: 0, units: 0 }, { at: 24 * HOUR, used: 24, units: 2 }];
const plan = pacePlan({ window: { start: 0, end: 168 * HOUR }, now: 24 * HOUR, readings, units: 2 });
// plan.count is 1: one unit uses 0.5 points in one hour, and 73 points are left for 144 hours
const event = paceEvent(plan, "sessions", 24 * HOUR);
// event is { type: "capacity", at: 86_400_000, resource: "sessions", capacity: 1 }
```

- With no measure, the count starts at `start`. It goes one step down when the use is more than `band` points ahead of the pace. It goes one step up when the use is behind by more than `band` points.
- The readings measure the points that one unit uses in one hour. After `measureHours` unit hours, the count is the largest whole count that lasts to the end of the window.
- At `stopAt` points, the count is 0. A running job is not stopped.
- A reading that is lower than the reading before it tells that a new window started. That pair measures nothing, so the readings of an earlier window stay useful.

| Param | Range | Default |
| --- | --- | --- |
| `start` | 0 to 1000 | 2 |
| `min` | 0 to 1000 | 1 |
| `max` | 0 to 1000 | 8 |
| `stopAt` | 1 to 100 | 97 |
| `band` | 0 to 50 | 3 |
| `measureHours` | 0 to 8760 | 24 |

## The pool of many accounts

A group can use more than one account, and each account has its own weekly window. `poolOf` adds the capacity that is left in each window. It drains the pool at one pace and gives the time at which the pool is empty:

```ts
import { poolOf, poolSummary, poolText } from "@mark1russell7/scheduler";

const DAY = 86_400_000;
const accounts = [
  { account: "a", reading: { at: 0, percent: 90, resetsAt: 2 * DAY }, lastUsed: 0 },
  { account: "b", reading: { at: 0, percent: 20, resetsAt: 5 * DAY }, lastUsed: 0 },
];
const pool = poolOf(accounts, { now: 0, budget: 1000, pace: 500 });
// pool.left is 900 tokens. The pool is empty after 1.8 days, so pool.forecast is "empty"
poolText(poolSummary(pool), "The team");
```

- A reading is good until the next use of its account. An account with a use after its reading is `unknown`, and the pool leaves it out.
- An account with a reset after its reading and no later use has a full window.
- The drain takes the account with the nearest reset first. No other order of the accounts lasts longer.
- `accountsFromReadings` finds the accounts in a log that names no account, because each account has its own reset time.
- `paceOf` gives the tokens of one day from the tokens of the last days.
- `pacePlan` is the rule for one account: it gives a count of units. `poolOf` is the forecast for many accounts, and it gives a time.

## The value of a plan

`planValue` gives the sum of the values of the jobs that end by each day of one plan. The velocity is its change on each day, and the acceleration is the change of the velocity. Each number has one decimal:

```ts
import { planValue } from "@mark1russell7/scheduler";

const shipped = [{ at: DAY, value: 2 }, { at: 3 * DAY, value: 5 }];
planValue({ shipped, start: 0, days: 3 });
// { value: [0, 2, 2, 7], velocity: [2, 0, 5], acceleration: [-2, 5] }
```

The two rates are one function: `slope(series, window)` gives the change of a series for each step over a window. The velocity is the slope of the curve, and the acceleration is the slope of the velocity. `planValue` uses a window of one day. The entry `/simulate` uses the same function with the window of its input:

```ts
import { slope } from "@mark1russell7/scheduler";

slope([0, 2, 2, 7]); // [0, 2, 0, 5]
slope([0, 2, 2, 7], 2); // [0, 2, 1, 2.5]
```

The end of each pick of `forwardRun` is the time of its job. One plan has one time for each job, so the curve has no band. The entry `/simulate` gives the curve with bands, from many seeded runs.

## A policy for each level

A shared computer has levels: the rack, a host, a virtual machine and a job. Each box of a level divides its capacity into shares, and a share can hold a box of a lower level. The policy of a level tells which share shrinks first when another share asks for more:

```ts
import { levelProblems, levelReorg, type LevelTree } from "@mark1russell7/scheduler";

const tree: LevelTree = {
  policies: { host: "in-order", vm: "most-room" },
  boxes: [
    {
      id: "host",
      level: "host",
      capacity: 100,
      reserve: 4,
      shares: [
        { id: "pool", limit: 48, floor: 16, step: 8 }, // 6 slots, and the pool keeps 2
        { id: "agents", limit: 40, floor: 20, box: "agents-vm" },
      ],
    },
    { id: "agents-vm", level: "vm", capacity: 40, shares: [{ id: "builds", limit: 24, floor: 8 }] },
  ],
};
levelProblems(tree); // []
levelReorg(tree, { box: "host", share: "agents", amount: 16 }).steps;
// the pool shrinks from 48 to 40, then the share of the agents grows from 40 to 56, and then its machine
```

| Policy | Which share shrinks first |
| --- | --- |
| `fixed` | No share shrinks. A share grows only into the free room. It is the default of a level. |
| `in-order` | The first share of the list, down to its floor. Then the next share. |
| `most-room` | The share with the most room above its floor. |

- `levelProblems` is the config check. It refuses floors, or limits, that are over the capacity of their box together with its reserve.
- It also refuses a share whose floor is below the need of the box in it. Under the policy `fixed`, a box needs the sum of its limits.
- `levelReorg` gives the steps of one ask. Each shrink comes before the growth, and the box in a share shrinks before the share. So each sum holds after each step.
- An ask that the box cannot give in full gets nothing. The field `short` tells the amount that is not there.
- `LEVEL_POLICY_SPACE` is the strategy space of the policies, with one stage for each level. `levelPoliciesOf(config)` turns a config of a search back into policies.

Each amount is a whole number in one unit, for example MiB. A box with two resources needs one tree for each resource.

## The multiqueue policy

Each queue has a share of the workers. The queue that is furthest below its target gets the next pick.

- The load of a queue counts its running jobs and its starts that ended in the window of the service.
- A queue with no job that can start gives its unused part to its spill queue. Without a spill queue, the other queues get that part by their shares.
- The wait of the oldest job of a queue adds to its score, up to one full worker. Thus a small queue does not wait without end.
- In a tree, the policy applies the rule on each level, from the top level down to a queue that holds jobs.
- In a queue, the order is the priority, then an overdue job, then a warm affinity key, then the oldest job.
- An overdue job goes before the other jobs of its priority. It does not go before a job of a better priority.
- Across the queues, an overdue first job gets the next pick, also over the shares. The best priority goes first, then the oldest job.
- With the param `urgent`, each job of a priority up to `urgentMaxPriority` is overdue at once. Thus it goes before each job of a worse priority, also over the shares.
- A queue with the flag `first` goes before the other queues of its level. While it has a job that can start, it gets each pick, also over an overdue job of another queue.

| Param | Default | Content |
| --- | --- | --- |
| `agingMs` | 1 day | The wait that adds one full worker to the score of a queue. The value 0 stops the aging. |
| `servedWindowMs` | 1 day | The window of the memory of the service. |
| `overdue` | `false` | With `true`, a job that waited too long goes before the other jobs of its priority, also over the shares. |
| `overdueAfterMs` | 1 day | The wait after which a job is overdue. The value 0 makes the priorities of the rule urgent. |
| `overdueMaxPriority` | 1 | The largest priority number of the overdue rule. |
| `urgent` | `false` | With `true`, each job of a priority up to `urgentMaxPriority` is overdue at once. |
| `urgentMaxPriority` | 0 | The largest priority number that is urgent. |

Each pick has the facts of each level of the tree: the queue, its target, its load and its aging. The fact `tier` tells that the rule `urgent` or `overdue` gave the pick. A pick by the shares has no `tier`.

### The last tier

The field `last` of the tree is the id of a queue that is not in the list of the queues. It is the queue of the jobs that no other queue takes:

- A job of the last tier starts only when no other queue gives a pick. The jobs start in the order of the state.
- The tier has no share, no aging and no overdue rule. Its jobs do not change the target of another queue.
- The policy `multiqueue` and the share policies have this tier. A pick of it has no levels.
- A policy that does not read the tree picks from all jobs, also from the queue of the last tier.
- `withLastTier(definition)` gives the tier to a policy of a host.

## The single-queue policies

Each of these policies reads the jobs that can start as one queue. It does not read the tree or the shares. The job with the lowest rank starts first. A tie goes to the earlier `since`, and then to the lower id. Thus a replay gives the same picks.

| Kind | The job that starts first | Params |
| --- | --- | --- |
| `fifo` | The job that waits longest. | None. |
| `strict-priority` | The lowest priority number, less 1 for each `agingMs` of wait. Thus each job gets its start. | `agingMs`: 1 day. |
| `shortest-job` | The smallest estimate of the size: the median, or the quantile `p` of the law. | `estimate`: `median`. `p`: 0.9, for `estimate: "quantile"`. |
| `shortest-remaining` | The smallest estimate of the rest of the size. The done part is the time of the earlier starts that stopped. | The params of `shortest-job`, and `unitMs`: 1. |
| `earliest-deadline` | The earliest `deadline`. A job with no deadline comes after each job with a deadline. | None. |

Three more policies also read the jobs that can start as one queue. In a tie, the order of the waiting jobs of the state decides, not the wait. Use them when the host keeps its jobs in an order of its own.

| Kind | The job that starts first |
| --- | --- |
| `priority-order` | The lowest priority number, with no aging. |
| `score-order` | The highest `score`. A job with no score comes after each job with a score. |
| `due-order` | The earliest `deadline`, then the lowest priority number. A job with no deadline comes last. |

No policy stops a running job. A policy that reads a law of sizes fixes each range parameter of the law from the seed of the pick.

## The share policies

Each of these policies reads the tree of queues and the share of each queue. On each level of the tree, the policy chooses one queue with a job that can start. In a queue that holds jobs, the lowest priority number starts first. A tie goes to the earlier `since`, and then to the lower id.

The policies keep no state between ticks. Each pick reads the counts again from the running jobs and the ended records of the view. A queue with a share of 0 gets a pick only when no other queue of its level has a job that can start.

| Kind | The queue that gets the next pick | Params |
| --- | --- | --- |
| `fair-share` | The lowest load over the share. The load is the count of running jobs plus the decayed usage of the queue. | `halfLifeMs`: 1 day. |
| `stride` | The lowest count of starts over the share, after the start. The count is the running jobs and the jobs that ended in the window. | `windowMs`: 1 day. |
| `lottery` | A draw with a weight of the share of each queue, from the seed of the pick. | None. |
| `drf` | The lowest dominant share over the share of the queue. The dominant share is the largest part of the capacity of one resource that the trees of the queue hold. | None. |

The decayed usage of a run is the time of the run, with a weight that halves each `halfLifeMs`, over `halfLifeMs / ln 2`. Thus one job with no end gives the usage 1. Two runs one after the other give the usage of one run over the two times.

The draws of `lottery` come from `random(seed).weighted(weights)` of `@mark1russell7/rigor-generators`. Each pick has its own seed, so a replay gives the same picks.

## The backfill policies

The kind `backfill` is EASY backfill. The base order is first in first out.

- The first job of the top level that cannot start is the head. Its claim must fit the capacity.
- The head gets a reservation at its shadow time. The shadow time is the estimated end of the running trees that free the room of its claim.
- A later job starts only when its estimated end is not after the shadow time. A job whose claim fits in the extra room also starts. The extra room is the free room at the shadow time less the claim of the head.
- A nested job of a running job, and a job that a running job waits for, start also before the shadow time. Thus each running tree can end.

The kind `conservative-backfill` is conservative backfill. The base order is first in first out, and each waiting job gets a reservation:

- The plan of the room has the claim of each running tree until its estimated end.
- Each job of the top level gets a reservation in the base order. It is the earliest time at which the claim of the job fits in the plan for its estimated size. The claim then goes into the plan.
- A ready job starts only when its reservation is at the time of the tick. So a later job starts out of order only when it delays no reservation.
- A nested job, and a job that a running job waits for, start at once, as in EASY backfill.

EASY backfill protects only the head. A later job can then delay a job after the head. Conservative backfill protects each job, but it starts fewer jobs out of order. Conservative backfill is a new kind, not a param of `backfill`. So the terms and the grid of `backfill` keep their meaning, and the gates of the registry hold the new kind.

The two kinds take the same estimate. It is the median or a quantile of the law of the rest of the size of a job, as in `shortest-remaining`. The params are `estimate`, `p` and `unitMs`, the time of one unit of size.

For a group, the two kinds use the sum of the claims of the group. EASY backfill starts a later group when its last estimated end is not after the shadow time. It also starts the group when the sum fits in the extra room. Conservative backfill gives one time to the jobs of a group, and each job keeps its claim until its own estimated end.

The tick gives the policy the jobs that cannot start in `view.blocked`, and the jobs that a running job waits for in `view.needed`. A policy of a host can read them too.

## The lease queue policy

The kind `lease-queue` is the queue of a lease broker, for example the memory leases of the jobs on one computer. The broker sends its facts as events, and one tick gives its grants:

- A nested job goes first, and a job that a running job waits for goes first too. The hold does not stop them.
- Then comes a job whose priority number is at most `urgentMaxPriority`. No wait lifts another job above it.
- Then comes the lowest priority number less the aging. Each full `agingMs` of the wait lowers the number by 1.
- The first job of the queue gets a hold after it waited `headWaitMs`. An urgent job gets its hold at once.
- With a hold, a later job starts when it ends before the start of the hold, or when it fits in the extra room.
- A job of an unknown length has a size of `unknownMs` or more. It passes the first job only while that job waited at most `unknownWaitMs`.

Three rules of a broker are data, and each default keeps the picks of a policy with no such rule:

- `openHold` is the room that a hold with no start keeps. The value `needs`, the default, keeps the needs of the first job. The value `claim` keeps its claim. Use `claim` when a start takes less room than the lease holds.
- The field `reserve` of a job counts in the hold too. So a forced job with a reserve gets a hold only when the reserve is not sufficient.
- `loanMaxMs` is the longest `loanMs` of a job that gets a loan. The default is 0. The estimate of a run on a loan is not after the end of the loan. A start in the free room keeps its own estimate, because nothing stops that run.

`leaseHoldOf(view, params)` gives the hold of a view: the first job, the start of the hold and its extra room.

`backfill` gives a reservation to the first job that cannot start, at each pick. `lease-queue` gives a hold only to the first job of the queue at the start of the tick.

The file `test/lease-log.json` has 42 recorded logs of the broker of `headroom`, with more than 1000 grants. The replay of each log gives the same grants at the same times. The logs come from runs of the broker on a counted room.

## Hybrid policies

A hybrid policy is a term of the combinators of `@mark1russell7/strategy-space`. A term is JSON data: a config of the policy space, or a combinator with its arguments.

- `policyTerm(policy)` gives the term of one policy.
- `termProblems(term, registry)` gives the problems of a value. An empty list tells that the term is good.
- `resolveTerm(term, registry)` gives the policy of a term. Each config resolves through the registry.
- `hybridPolicy(kind, term, registry)` gives a definition with its own kind. Then `tick`, `replay`, `explain` and `forwardRun` take the policy `{ kind }`.

```ts
import { POLICIES, emptyState, hybridPolicy, policyRegistry, policyTerm, termProblems, tick, type Job } from "@mark1russell7/scheduler";

const term = {
  combinator: "sequence",
  args: [policyTerm({ kind: "fair-share" }), policyTerm({ kind: "earliest-deadline" })],
};
termProblems(term); // []
const registry = policyRegistry([...POLICIES.values(), hybridPolicy("deadline-in-share", term)]);

const tree = { queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null };
const job = (id: string, queue: string, deadline: number): Job => ({
  id,
  queue,
  size: 1,
  needs: { workers: 1 },
  deps: [],
  priority: 1,
  affinity: null,
  since: 0,
  deadline,
});
const waiting = [job("b1", "build", 9000), job("b2", "build", 5000), job("b3", "build", 7000), job("d1", "docs", 8000), job("d2", "docs", 1000)];
const state = { ...emptyState(tree, [{ id: "workers", capacity: 3 }]), waiting };
tick(state, { kind: "deadline-in-share" }, 0, registry).picks.map((pick) => pick.job); // ["b2", "d2", "b3"]
```

The shares choose the queues `build`, `docs` and `build`. In each queue, the earliest deadline starts first. `fair-share` alone gives `b1`, `d1` and `b2`. `earliest-deadline` alone gives `d2`, `b2` and `b3`.

Each combinator has one meaning in a pick:

| Combinator | Arguments | Spec | The pick |
| --- | --- | --- | --- |
| `sequence` | 2, in order | None. | The first argument chooses a queue with its pick. The second argument picks from the jobs of that queue. |
| `fallback` | 2, in order, not equal | None. | The pick of the first argument. When it gives no job, the pick of the second argument. |
| `portfolio` | 2 to 16, in any order, not equal | `{ pick }` | Each argument proposes one job. The pick rule chooses one of the proposals. |
| `dispatch` | 2 to 16, in order | `{ measure, limits }` | A measure of the view chooses the argument that picks. |

- **`sequence`.** The view of the second argument has the ready jobs and the blocked jobs of the queue of the first pick. It also keeps each job that a running job waits for. Thus a second argument that holds jobs back, for example `backfill`, does not hold a running tree. When one argument gives no job, the sequence gives no job. The facts of the levels come from the first pick.
- **`fallback`.** The first argument picks. The second argument picks only when the first gives no job, for example when `backfill` holds the jobs for its head.
- **`portfolio`.** An argument that gives no job makes no proposal. The pick rules are in the table below. A tie goes to the first argument in the canonical order of `canonicalTerm`, which sorts the arguments by their canonical JSON. Thus the order of the arguments in the term does not change a pick.
- **`dispatch`.** The `limits` increase, and a `dispatch` of `n` arguments has `n - 1` limits. A value at or below the limit `i` goes to the argument `i`. A value above the last limit goes to the last argument. The measure is read again at each pick.

| Pick rule | The proposal that the `portfolio` gives |
| --- | --- |
| `vote` | The job with the most proposals. A vote needs 3 or more arguments. |
| `oldest` | The proposed job that waits longest. |
| `priority` | The proposed job with the lowest priority number. |
| `deadline` | The proposed job with the earliest deadline. A job with no deadline comes after each job with a deadline. |

| Measure | The value of the view |
| --- | --- |
| `ready` | The count of the jobs that can start. |
| `blocked` | The count of the jobs that cannot start, with each dependency complete and the parent running. |
| `running` | The count of the running jobs, with the earlier picks of the tick. |
| `oldest-wait` | The longest wait of a job that can start, in milliseconds. |
| `utilization` | The largest part of the capacity of one resource that the running jobs hold, from 0 to 1. |

Each argument gets the view and the seed of the pick with no change. Thus a part gives the same pick in a hybrid as alone on that view. A replay with the same seed gives the same picks, also for a hybrid that draws. The tick gates each pick of a hybrid as it gates each other pick, so a hybrid keeps the safe order.

The `product` of the strategy space joins two spaces into one space. It is not a term over the configs of one space, so a term with a `product` has a problem.

`termProblems` finds these problems. Each problem names its place: `the root`, or the indexes of the arguments, for example `1.0`. `resolveTerm` throws a `RangeError` with the problems.

- A value that is not a term, a term with a config and a combinator, an unknown key, and arguments that are not a list.
- An unknown combinator, an unknown kind of policy and a bad param.
- A bad count of arguments, the same argument two times in a `fallback` or a `portfolio`, and a bad spec.
- A time budget in a spec, because a budget makes a term that is not deterministic.
- An unknown pick rule, a vote of 2 arguments and an unknown measure.
- A term that is deeper than `MAX_TERM_DEPTH`, which is 8.

## The flat entry

The entry `@mark1russell7/scheduler/multiqueue` gives the same rule with no state. Use it when the caller keeps its own state. Its input is one list of queues, the candidates and the counts.

```ts
import { multiqueueOrder } from "@mark1russell7/scheduler/multiqueue";

const candidate = (ref: string, queue: string) => ({ ref, queue, priority: 1, repo: null, since: 0 });
const picks = multiqueueOrder({
  queues: [
    { id: "a", share: 3 },
    { id: "b", share: 1 },
  ],
  spill: null,
  candidates: [candidate("a/0", "a"), candidate("a/1", "a"), candidate("a/2", "a"), candidate("b/0", "b")],
  claims: {},
  warm: [],
  now: 0,
  agingMs: 0,
});
picks.map((pick) => pick.candidate.ref); // ["a/0", "a/1", "b/0", "a/2"]
```

The field `overdue` of the input is one tier or a list of tiers. A candidate is overdue when one tier holds it. A tier with `afterMs: 0` makes its priorities urgent:

```ts
const DAY = 86_400_000;
const job = (ref: string, queue: string, priority: number, since: number) => ({ ref, queue, priority, repo: null, since });
const input = {
  queues: [
    { id: "a", share: 1 },
    { id: "b", share: 1 },
  ],
  spill: null,
  candidates: [job("a/late", "a", 1, 0), job("a/new", "a", 0, 2 * DAY), job("b/new", "b", 0, 2 * DAY)],
  claims: { b: 3 },
  warm: [],
  now: 2 * DAY,
  agingMs: 0,
};
// The priority 1 is overdue after one day. The overdue a/late does not go before a/new, which has a better priority.
multiqueueOrder({ ...input, overdue: { afterMs: DAY, maxPriority: 1 } }).map((pick) => pick.candidate.ref); // ["a/new", "a/late", "b/new"]
// The priority 0 is urgent. Thus b/new goes before a/late, also over the shares.
const tiers = [
  { afterMs: 0, maxPriority: 0 },
  { afterMs: DAY, maxPriority: 1 },
];
multiqueueOrder({ ...input, overdue: tiers }).map((pick) => pick.candidate.ref); // ["a/new", "b/new", "a/late"]
```

The engine policy holds two tiers: the tier of the param `overdue`, and the urgent tier of the param `urgent`. The params `{ overdue: true, overdueAfterMs: DAY, overdueMaxPriority: 1, urgent: true, urgentMaxPriority: 0 }` give the tiers of this example.

A candidate can have an `affinity`: the part of its files that a recent run also needed, from 0 to 1. In a queue, the order is the priority, an overdue wait, a warm repository, the larger affinity and the age. Thus a candidate with no shared file waits only until it is overdue:

```ts
const near = (ref: string, affinity: number, since: number) => ({ ref, queue: "a", priority: 1, repo: null, affinity, since });
const files = { ...input, candidates: [near("old", 0, 0), near("half", 0.5, DAY), near("all", 1, DAY)], now: DAY };
multiqueueOrder(files).map((pick) => pick.candidate.ref); // ["all", "half", "old"]
multiqueueOrder({ ...files, overdue: { afterMs: DAY, maxPriority: 1 } }).map((pick) => pick.candidate.ref); // ["old", "all", "half"]
```

The caller calculates the affinity, for example from the files of the last run of the worker. A job of the engine has no such field: its `affinity` is a key, and a warm key decides. `multiqueueReplay` has none too, because the last run changes from start to start.

A caller can have its own rank of the candidates, for example the worth of each candidate for each hour of work. With `ranked: true`, the order of the candidates is this rank, and the best candidate is the first of the list:

```ts
// The candidates of the last example, in the order of their worth.
multiqueueOrder({ ...input, ranked: true }).map((pick) => pick.candidate.ref); // ["a/late", "a/new", "b/new"]
```

The rank replaces the priority, the warm repository, the affinity and the age in a queue. The overdue candidates, and each candidate of a better priority than one of them, still go first. The engine has no rank: a job has no field for it.

### The replay of a pick history

`multiqueueReplay` answers this question: which jobs does the policy pick at the times of your real picks? Use it before you change the shares of your queues.

```ts
import { multiqueueReplay } from "@mark1russell7/scheduler/multiqueue";

const HOUR = 3_600_000;
const open = [{ from: 0, until: null, since: 0 }];
const { picks, idle } = multiqueueReplay({
  queues: [{ id: "build", share: 1 }, { id: "docs", share: 1 }],
  spill: null,
  jobs: [
    { ref: "build/1", queue: "build", priority: 1, repo: "app", open, runMs: 2 * HOUR },
    { ref: "build/2", queue: "build", priority: 1, repo: "app", open, runMs: HOUR },
    { ref: "docs/1", queue: "docs", priority: 2, repo: "site", open, runMs: HOUR },
  ],
  starts: [{ at: 0, worker: "one" }, { at: HOUR, worker: "two" }, { at: 3 * HOUR, worker: "one" }],
  agingMs: 0,
  servedMs: 24 * HOUR,
});
picks.map((pick) => pick.ref); // ["build/1", "docs/1", "build/2"]
idle; // []
```

- Each start is one worker that took a job in the real history. The replay gives that worker one pick at the same time.
- A job is a candidate while one of its windows in `open` holds the time. It runs for `runMs`, and that run is a claim of its queue.
- A pick that ended in the last `servedMs` counts in the load of its queue. The last known repository of a worker is warm.
- The history of the dependencies stays as it is. Thus the replay measures the order of the picks, and not the work that a new order opens.

### The functions of the entry

The entry has `multiqueueOrder`, `multiqueuePick`, `multiqueueReplay`, `multiqueueTargets` and `multiqueueProblems`. With no rank, one tick of the engine gives the picks of `multiqueueOrder` for the same facts. A test holds this for each case of the suite and for random inputs.

## The simulator

The entry `@mark1russell7/scheduler/simulate` runs a seeded Monte Carlo of a policy over the dependency graph of the jobs. Each run uses the tick of the engine on a clock.

- Each job has a size class or a fixed work time in days. It also has a value for each day after it ships, dependencies and an optional group.
- Each size class has a lognormal law: a median and a spread. `fitSizeLaws(records)` fits the laws from measured sizes with `@mark1russell7/rigor-statistics`.
- A free worker takes the job that the policy picks. A job is ready when each dependency shipped. The workers are a count, or counts by day.
- A review stage adds a review delay and fix rounds after the work. The worker is free during the review.
- A speedup edge makes the work of a target faster by a factor from the ship time of its job. A target is the workers, a queue, a group or the review.
- A stream of new jobs adds jobs on each day at its rate.
- Each run gets a seed from the seed of the input. Each job gets its draws from the seed of the run and its id. Thus each policy gets the same draws.

```ts
import { simulate, type SimulationInput } from "@mark1russell7/scheduler/simulate";

const input: SimulationInput = {
  jobs: [
    { id: "a", size: 1, value: 2, group: "g" },
    { id: "b", size: 2, value: 3, deps: ["a"], group: "g" },
  ],
  workers: 1,
  horizonDays: 10,
  policy: { kind: "fifo" },
  runs: 1,
  seed: 1,
  worthOf: ["a"],
};

const result = simulate(input);
result.curve.value.map((band) => band.p50); // [0, 2, 2, 5, 5, 5, 5, 5, 5, 5, 5]
result.groups[0]; // { group: "g", p50: 3, p80: 3, finished: 1, chain: { a: 1, b: 1 } }
result.worth[0]?.estimate; // 39
```

The result has these parts:

- `curve`: the value curve `V(t)` on each whole day, with p10, p50 and p90 bands. `V(t)` is the sum of the values of the jobs that shipped at day `t` or before. The velocity and the acceleration have bands too.
- `volume`: the area under `V(t)` over 30 days, in value days, with a bootstrap interval.
- `groups`: the finish of each group at p50 and p80. Each group also has the share of the runs in which each job is on the longest chain to the finish.
- `critical`: the critical index of each job. It is the share of the runs in which the job is on the longest chain to the finish of its group.
- `worth`: the worth of each job of `worthOf`. It is the area between the curve with the job first and the curve without it, over 30 days, as an interval.
- `record`: the record of the run as plain JSON data. It has the content hash of the input, the policy and the seed of each run. It also has the bands of the curve, the volume and the worth of each job.
- `runs`: with `keepRuns`, the start and the ship time of each job in each run.

In the run without the job, the job still takes its work time first. But it gives no value, it opens no dependent job and it starts no speedup. Thus the worth is the gain of the job, and its cost stays in its size. The job `b` of the example does not start without `a`, so the worth of `a` is the full volume.

`compareSimulations(input, policies)` runs each policy on the same seeds. Each row has the paired difference of its volume from the first policy. `withPriorities(input, scores)` gives the rank of a score as priorities for the policy `strict-priority`. `costOfDelayScores(input)` gives the score `value-per-size` of each job, and `valuePerSizeScores` is its second name. `worthScores(input, result)` gives the score `worth-per-size`.

`simulateSpeedups(input, variants)` simulates an input and the same input with other speedup edges, on the same seeds. Use it to know what the edges of each job give:

```ts
import { simulateSpeedups, type SimulationInput } from "@mark1russell7/scheduler/simulate";

const input: SimulationInput = {
  jobs: [
    { id: "tool", size: 1 },
    { id: "app", size: 4, value: 2, deps: ["tool"] },
  ],
  workers: 1,
  horizonDays: 10,
  policy: { kind: "fifo" },
  runs: 1,
  seed: 1,
  speedups: [{ job: "tool", factor: 2, target: { kind: "workers" } }],
};

const { base, rows } = simulateSpeedups(input, [{ label: "no edges", speedups: [] }]);
base.volume.estimate; // 14
rows[0]?.volume.estimate; // 10
rows[0]?.difference.estimate; // -4
```

- Each row has the `volume` of the variant and its paired `difference` from the base. They have the same bytes as a simulation of that variant.
- An edge changes only the times after the ship of its job. Thus a variant takes the state of the base run until the first time that differs, and it calculates only the rest.
- `equalRuns` counts the runs in which no time differs. Such a run costs nothing more.
- The base gets the worth of a job only with the field `worthOf`.

`replaySimulation(record, input)` does the input of a stored record again. It gives `same: true` when the input has the hash of the record and the new record is the same. This holds also after a pass through JSON text. Otherwise `problems` names the fields that differ. An input with another hash does no run.

The cost of a run does not grow with the dependencies of the backlog. An index holds the jobs that can start, and it changes only at a ship, a new job or a start. Each job of a simulation takes one worker, so a clock step asks the policy for a job and does no general tick. The two runs of a worth share their first part with the base run too. A test counts the reads of the dependencies, and it fails when a clock step reads the full backlog again.

A file of the tests keeps the run of the release 0.2.1, with its general tick. The property tests compare each run with it byte for byte, for 15 policies. A golden record holds 200 full results of that release. The speed gate in CI also times two seeded simulations of 400 jobs against the base commit. Two more gates in CI read one call with 12 variants (`bench/read.ts`):

- At 445 jobs, the call takes at most one fifth of the time of the release 0.2.1, with the same answers.
- From 100 to 10000 jobs, the time grows at most 40 times. From 1000 to 10000 jobs, it grows at most 10 times. The step from 100 to 1000 jobs has no limit of its own, because the backlog fills the horizon only at the larger count.

## A load on a shared machine

The simulator above has a fixed backlog and workers. A machine that jobs share has an open stream of jobs, and each job holds a lease of its memory. The entry `@mark1russell7/scheduler/load` makes such a stream from a seed and runs the policies of the engine on it:

```ts
import { compareLoads, runLoad, type LoadInput } from "@mark1russell7/scheduler/load";

const load: LoadInput = {
  resources: [{ id: "memory", capacity: 4096 }, { id: "browser", capacity: 1 }],
  resource: "memory",
  tree: { queues: [{ id: "team-a", share: 1 }, { id: "team-b", share: 1 }], spill: null },
  streams: [
    {
      id: "day",
      burstsPerHour: 60,
      more: 0.5,
      gapMs: 20_000,
      kinds: [
        { id: "test", share: 9, durationMs: { law: { family: "lognormal", mu: 10.5, sigma: 1 } }, use: { law: { family: "lognormal", mu: 6, sigma: 0.7 } }, useOfLease: { law: 0.5 } },
        { id: "page", share: 1, durationMs: { law: 90_000 }, use: { law: 1500 }, useOfLease: { law: 0.75 }, needs: { browser: { law: 1 } } },
      ],
    },
  ],
  lease: { step: 64, min: 256 },
  policy: { kind: "lease-queue" },
  horizonMs: 3_600_000,
  seed: 1,
};

const { score, samples } = runLoad(load);
samples.length; // 60: one sample for each minute
score.unusedLease > 0.4; // true: the tests use half of their leases
const rows = compareLoads(load, [
  { label: "in order", policy: { kind: "fifo" }, reservation: { afterMs: 0 } },
  { label: "shortest first", policy: { kind: "shortest-job" } },
]);
rows.map((row) => row.score.jobs === score.jobs); // [true, true]: each policy gets the same jobs
```

- **The jobs.** A stream has a rate of bursts, a size of a burst and kinds with shares. Each kind has a law of its real time, its real use and the part of its lease that it uses.
- **The facts of a policy.** A policy sees the lease and the expected time. `timeError` sets the error of the expected time. The real time gives the end of a job, and the real use gives the numbers of the use.
- **The policies.** Each policy of the engine runs, and there is no second copy of a policy. `fifo` starts the oldest job that fits. With a reservation after 0 milliseconds, a job that cannot start holds its room, and a smaller job does not take that room. The score of a job is its lease, so `score-order` starts the largest job that fits.
- **The sizes.** A size is in milliseconds. Give `unitMs: 1` to a policy with the param `unitMs`, for example `backfill`.
- **The rules of a broker.** A kind can have a claim above its lease (`claimOfLease`), a `reserve` and a `loanMs`. With a `loanMs`, the machine measures the unused room of the leases before each tick. The score then has `loans`: the counts of the loans and the time that the stopped runs lost.
- **An exclusive slot.** Use a resource of the capacity 1. Two kinds that cannot run together need the same resource.
- **The seed.** The same input gives the same run. A longer horizon keeps the first jobs, and one more stream does not change the jobs of the others. Thus a page can continue a run with a longer horizon.
- **The machine.** `capacitySteps` changes the capacity of the measured resource over time. A job above the largest capacity is refused.
- **The score.** It has the mean, the quantile 0.95 and the maximum of the waits. It also has the use of the capacity, the unused part of the leases and the time above the capacity.

One seed is one sample, so compare the policies on 20 seeds or more. The time of a run grows with the jobs and with the length of the queue. A run of 400 jobs takes less than 0.1 seconds for most policies.

## The worth of an item

An item can make other items faster. The entry `@mark1russell7/scheduler/worth` gives the worth of each item over such a graph of impacts. It is a pure calculation with no runs and no clock:

```ts
import { worthOf, worthPaths, type WorthItem } from "@mark1russell7/scheduler/worth";

const items: WorthItem[] = [
  { ref: "tool", value: 0, hours: 4, speeds: [{ to: "app", factor: 2 }] },
  { ref: "app", value: 24, hours: 10, speeds: [{ to: "docs", factor: 1.25 }] },
  { ref: "docs", value: 48, hours: 20, groups: [{ id: "writing", share: 1 }] },
];

const result = worthOf(items);
result.items.map((item) => item.direct); // [0, 720, 1440]
result.items[1]?.gain; // 8: "app" saves 4 hours of "docs", and "docs" gives 48 points in 24 hours
worthPaths(items, "tool").map((path) => path.refs.join(" > ")); // ["tool > app", "tool > app > docs"]
```

| Term | Formula |
| --- | --- |
| The direct value | `value x horizonDays + valueOnce`. The default horizon is 30 days. |
| The saved part of an edge | `1 - 1 / factor`. A factor of 1 or less saves nothing. |
| The span of a target | `hours / 24 / horizonDays`, 1 at most |
| The value that an edge brings forward | The sum over its targets of `saved part x share x span x (direct + damping x gain)` |
| The gain of an item | The sum of its edges, up to the direct value of all items |
| The worth of an item | `direct + gain`. `perHour` is the worth divided by the hours. |

- An edge names an item or a group. A group edge counts for each member with its share, and not for the item of the edge.
- The damping has the default 0.85. The first edge of a path has no damping, and each later edge has it one time.
- A graph can have cycles. The iteration starts at a gain of 0 and only goes up to its limit. `converged` tells that it came to its end, and `capped` counts the items at the limit.
- `worthPaths(items, ref)` gives the paths of one item with the most value. `worthEdgesIn(items, ref, result)` gives the edges that make one item faster.
- `worthProblems(items)` gives the problems of a graph, for example a repeated ref. `worthOf` refuses no graph: it reads a bad number as 0.

The simulator gives another worth: the volume that a run loses without the job. That worth reads the policy, the workers and the dependencies. The worth of this entry reads only the values, the hours and the edges.

## The topology policy space

The entry `@mark1russell7/scheduler/topology` holds the ways to put work items into model sessions, and a cost model for each way.

- `TOPOLOGY_SPACE` is a strategy space with eight axes, and each axis has a closed set of values. The axes are the session key, the sessions for each key and the session life. The context policy, the worker kind, the work in progress, the classes and the pick are axes too.
- The context policy is `continue`, `clear`, `fork`, `resume` or `fresh`. The worker kind is `none`, `subagent` or `headless`.
- The constraints of the space hold the rules between the axes. For example, `fresh` and `fork` need a worker, and `clear` needs one item in progress.
- The presets `T1` to `T9` are the named configs of the space. `topologyProblems(point)` gives the problems of a point, and `topologyOf(config)` turns a config of a search back into a point.

The check of the weights and the cost of one call come from the entry `/context`. The episode of this entry gives the parts of the cost in closed form, and its total is the total of `/context`.

The weights of the tokens are an input, and the engine holds no weight as a constant. Thus one model gives the cost in price units and in meter tokens:

- `episodeCost(calls, start, growth, cap, weights)` gives the cost of the calls of one episode. The context grows at each call. At the cap, the session compacts. Then each call has the mean cost of the compaction cycle. The parts of the cost are the reads, the writes, the start, the compaction and the output.
- `continueCost`, `clearCost`, `freshCost`, `forkCost` and `resumeCost` give the cost of one item for each context policy. The cold-call ratios scale the calls of a fresh worker, a clear and a fork.
- `contextChoice(calls, context, weights)` gives the cost of each policy and the choice of the rule. The rule keeps continue when the live session is the cheapest. Else it takes the cheapest of the other policies. After a wait longer than the cache life, a resume takes the place of continue.
- `freshClosedForm(context, weights)` gives the closed form of a fresh worker against continue, before its first compaction. The form has the excess of the first call, the difference of the second call, the curvature and the roots.
- `pairMergeUpsPerHour`, `countPairMergeUps` and `prCiDollars` give the merge-ups between sessions on one repository and the CI dollars of a pull request.
- `workerLimits(wip, wipPerSession, limits)` gives the workers of each limit and the minimum. The limits are the demand, the plan pool, the CI money of a day, the process starts and the memory.

```ts
import { contextChoice, simulateTopologies, type ContextTerms } from "@mark1russell7/scheduler/topology";

const price = { read: 0.05, write: 1.25, output: 5 };
const meter = { read: 1, write: 1, output: 1 };
const context: ContextTerms = {
  cap: { cap: 217_000, post: 105_000 },
  live: { growth: 1_388, output: 618 },
  worker: { start: 60_000, cached: 0.34, growth: 2_125, output: 793 },
  clear: { fixed: 55_000, item: 5_000 },
  fork: { parent: 60_000, item: 5_000 },
};

contextChoice(30, context, price); // { live: "continue", costs: { continue: 431013, clear: 267191.4, fresh: 376638.75, fork: 342618.75 }, choice: "clear" }

const result = simulateTopologies({
  items: [
    { id: "a", size: "S", repository: "web" },
    { id: "b", size: "M", repository: "web", deps: ["a"] },
    { id: "c", size: "M", repository: "api" },
  ],
  calls: { S: 30, M: 67 },
  policies: ["T3", "T4", "T7"],
  units: { price, meter },
  context,
  speed: { pace: 1, startHours: 0.1 },
  wip: 3,
  limits: { nonWorkers: 0 },
  runs: 1,
  seed: 1,
});
result.rows.map((row) => [row.policy, Math.round(row.cost["price"]?.total.p50 ?? 0), row.finishHours?.p50]);
// [["T3", 2356204, 3], ["T4", 2211426, 2.2], ["T7", 1621997, 2]]
```

`simulateTopologies(input)` runs each topology on the same items and the same draws:

- Each item has a size class. The calls of a size class are a number or a law of `@mark1russell7/rigor-generators`. The cold-call ratios and the pace of a worker can be laws too.
- A topology with worker classes multiplies the cost of each item by `m_c + e_c·m_next`. A headless worker adds the cost of its runner. A topology with subagents or forks adds the cost of its parents over the finish.
- The workers are the minimum of the limits. The finish of the set is the longest of three times. These are the work of the pool, the longest chain of dependencies and the work of the busiest key.
- Each row has the cost in each unit with p10, p50 and p90 bands, and the mean of each part. It also has the workers, the finish, the peak sessions, the memory, the starts and the CI money.
- The record holds the canonical hash (RFC 8785, SHA-256) of the input and of the rows. `checkTopologyRecord(input, record)` runs the input again and compares the hashes.

## The grants of a lease tree

The entry `@mark1russell7/scheduler/lease-tree` has the grant rules of a tree of leases for one resource. It imports no module. A lease can hold room inside a lease, and an outer job waits for its inner jobs.

```ts
import { drawOf, footOf, type TreeFacts } from "@mark1russell7/scheduler/lease-tree";

// A driver of 3000 MB uses 500 MB. A worker of 1000 MB inside it uses 400 MB. A test of 1500 MB inside the worker uses 1200 MB.
const nodes = [
  { id: "driver", parent: null, hold: 3000, used: 500 },
  { id: "worker", parent: "driver", hold: 1000, used: 400 },
  { id: "test", parent: "worker", hold: 1500, used: 1200 },
];
const facts: TreeFacts = {
  children: (id) => nodes.filter((node) => node.parent === id).map((node) => node.id),
  hold: (id) => nodes.find((node) => node.id === id)?.hold ?? 0,
  used: (id) => nodes.find((node) => node.id === id)?.used ?? 0,
};
footOf("worker", facts); // 1900
const draw = drawOf(1500, [{ id: "worker", unused: 600 }, { id: "driver", unused: 1500 }], 0);
draw.chain; // [{ id: "worker", amount: 600 }, { id: "driver", amount: 900 }]
```

- `footOf(id, facts)` gives the room of a subtree: the larger of the hold, and the use plus the lent room plus the rooms of the children.
- `drawnOf` gives the part of a hold that the children and the borrowers took. `unusedOf` gives the rest of the hold.
- `drawOf(need, chain, free, lenders)` takes from the chain of outer leases first, the nearest first. Then it takes from the free room, then from the lenders.
- The lent room first fills a free room below 0, because the pool already promised that part.
- `heldNodes(nodes)` gives the granted leases that cannot end before a wait ends.
- `isStuck` and `blocksItself` tell if a waiting lease cannot fit after the end of the other leases.
- `deadlockStep(waiters, since, now, graceMs)` cancels one stuck lease after the grace time: the youngest that its own tree blocks, else the youngest.
- `leaseTreeOrder(leases)` orders leases as a tree with a depth. `liveTempIds(leases)` gives each active lease and each outer lease of an active lease.

## The context plan

The entry `@mark1russell7/scheduler/context` has a cost model of the sessions that run jobs. A session reads its context at each call. Thus a job in a warm session costs other tokens than the same job in a fresh session. The weights of each kind of token are an input.

```ts
import { contextPlan, type EpisodeTerms } from "@mark1russell7/scheduler/context";

const live: EpisodeTerms = { growth: 1388, output: 618, compaction: { max: 217_000, after: 105_000 } };
const plan = contextPlan({
  calls: 30,
  weights: { read: 0.05, write: 1.25, output: 5 },
  live,
  cacheLifeMinutes: 5,
  session: { idleMinutes: 1 },
  clear: { fixed: 55_000, job: 5_000 },
  fresh: { context: 60_000, cached: 0.34, terms: { ...live, growth: 2125, output: 793 } },
});
plan.choice; // "clear"
plan.costs.map((cost) => [cost.policy, cost.ratio]); // continue 1, clear 0.62, fresh 0.87
```

- `episodeCost(calls, start, terms, weights)` gives the cost of the calls of one session on one job. The context grows at each call. At the maximum context, the session compacts.
- In the mode `cycle`, each call from the first compaction costs the mean call of the cycle. In the mode `event`, each compaction is one read of the maximum context and one write of the context after it.
- `cycleCost(terms, weights)` gives the mean call of the compaction cycle.
- `contextPlan(input)` gives the cost of each policy of the input and the policy with the lowest cost. A wait longer than the cache life turns a continue into a resume.
- The tie rule: on equal cost, the order is continue, resume, clear, fork, fresh. The policy that keeps the most context wins.
- `contextPlanByUnit(input, units)` gives the plan in each unit, and tells if the units agree. A unit can change the sign of a gain.
- `freshClosedForm(fresh, live, weights)` gives the difference of a fresh worker and a continue as a quadratic in the calls, with its roots.
- The quadratic holds up to `validUpTo = ceil((max − context) / growth)` calls, before the first compaction of the worker. `validRoots` holds only the roots in that range.
- `continueGain` and `continueThreshold` give the affinity rule of one job: a continue pays when `held / needed < (write / read) / calls + spread`.
- `forkGain` and `forkThreshold` give the rule of a parent: `k` children pay when `parent / needed < (calls·spread + write / read) / (calls + (write / read) / k)`.
- `fileOverlap(held, needed)` gives the share of the held files that a job needs.
- `affinityOrder(candidates, session, options)` puts a candidate with a larger gain first, only in the first run of the first band of the policy order.
- `parentPlans(jobs, options)` groups the jobs that share files. A group gets a lean parent when the gain is more than 0 and the parent fits its budget.

## The laws that the tests hold

- The running jobs do not hold more of a resource than its capacity after a tick. With loans and reserves, they do not hold more than the capacity, the largest reserve of a running job and the room to lend.
- A tick is a function of its inputs. It does not change its inputs.
- A job does not start before the end of each dependency.
- With nested jobs and true claims, each job starts and ends after a finite count of ticks. Without the safe-order rule this test fails.
- With true claims, the explain query finds no stuck job after each tick.
- With loans, reserves, nested jobs and falls of the lent room, each job starts and ends, and the running trees keep a safe order. Without the check of the safe order at the return of a loan, a seeded load breaks this order.
- A job gets one loan at most, and no job runs on a loan after the end of that loan.
- Each policy of the registry keeps a safe order at each start, and each job of each load starts and ends. A policy that holds back the jobs of one queue fails this test.
- No two policies of the registry give the same picks on each state of a seeded set.
- Each hybrid of a seeded sample of terms keeps a safe order at each start, and each job of each load starts and ends. A hybrid that holds back the jobs of one queue fails this test.
- A `backfill` inside a `sequence` ends each job of a load with a running tree in another queue. Without the jobs that a running tree waits for in the view of the second argument, that load deadlocks.
- Each hybrid of a set of 10 gives other picks than each of its parts on a seeded set of states. The test finds a `fallback` whose first part always picks.
- Each combinator gives the pick of its meaning on each view of the seeded set.
- A term gives the same picks after a round trip through a JSON text. A recorded history of a hybrid that draws replays pick for pick.
- The order of the arguments of a `portfolio` does not change a pick.
- A value of any shape gives problems or a policy. `resolveTerm` throws only a `RangeError`, and only for a value with problems.
- With the shares 3 and 1, the share policies give the picks of a forward run near the ratio 3:1. The lottery gives each queue its part of 4000 seeded picks.
- The decayed usage of two runs one after the other is the sum of their usages. One half-life halves the usage of an ended run.
- A pick of the backfill policy after the head does not move the shadow time of the head later. When each job needs one slot, backfill gives the picks of first in first out.
- A pick of the conservative backfill policy does not move the reservation of a waiting job later, also with groups. When each job needs one slot, it gives the picks of first in first out.
- Conservative backfill and EASY backfill give other picks on a seeded set of states.
- The replay of each recorded log of a lease broker gives the grants of the broker. The policies `fifo`, `strict-priority` and `backfill` give other grants.
- Two fresh processes give the same picks for the recorded logs and for each policy of the registry. The determinism gate (`bench/replay.ts`) reads this in CI, and its flip adds a value of the process.
- After each step of a reorg, the limits of each box fit in its capacity, on 400 seeded trees with 12 asks each. With the steps in the opposite order this test breaks a sum.
- In no tick does a part of a group start while the rest of the group waits. Each policy of the registry and a seeded sample of hybrids keep a safe order and end each job of each load with groups. Without the group rule this test fails.
- In a forward run with lanes, the jobs of a group start at one time, each on its own lane. A nested job runs inside the time of its parent, and each lane runs one job of the top level at a time.
- With aging, a stream of new jobs of a high priority does not hold back a job of a low priority without end.
- A recorded history replays pick for pick, also from stored JSON text.
- A replay of two lists in sequence gives the result of a replay of the two lists as one list.
- The picks of each queue stay near its share of all picks, at each point of the order.
- The picks do not change when the queues get other ids.
- The picks of one queue keep the order of the priorities. An overdue entry does not go before a better priority.
- With an urgent tier for the priority 0, each entry of the priority 0 gets a pick before each other entry.
- With an affinity, 10,000 seeded inputs give the picks of the first implementation of the policy. The order in each queue is the order of the rule.
- One tier of the overdue rule and the list of that one tier give the same picks.
- While a queue with the flag `first` has an entry, no other queue gets a pick. With no flag, the picks do not change.
- With a rank and no overdue rule, the picks of each queue keep the order of the input.
- With the param `urgent`, no tick of the engine picks a job of a worse priority while an urgent job can start.
- The urgent tier and the overdue tier of the engine policy give the picks of the flat entry for the same tiers.
- A record of the picks of the multiqueue holds each pick of the policy. Only a breaking change of the order changes the record.
- A record of the forward plan holds each pick, lane, start and end of the forward run. It has a recorded plan of a real queue of work, with 232 picks, and 120 seeded inputs.
- A record of the plan of each scenario policy holds each pick, lane, start and end of the first implementation. It has the recorded plan and 60 seeded inputs, with a last tier, a first queue and an urgent rule. A run with no last tier or with no first queue fails this test.
- Each state-order policy gives the stable sort of the jobs by its rank.
- The jobs of the last tier do not change the picks of the other queues.
- In a forward run, a lane runs one job at a time, and a job starts after each of its dependencies ends.
- A recorded table holds the waits and the use of each policy on two recorded inputs. On seeded inputs, the use of each row is the busy time of the lanes.
- A move of each time of the input moves each pick of a forward run by the same time.
- In each band of a simulation, p10 is not above p50, and p50 is not above p90. The same seed gives the same simulation.
- A job with no value, no dependent job and no speedup edge has the worth 0.
- With one worker and first in first out, a speedup factor above 1 does not make a group finish later on the same seeds.
- A scale of each value scales the value curve and the volume of a simulation by the same factor.
- A seeded test makes forests of leases. In each tree, the sum of the unused holds is the room of the root less the uses and the lent rooms.
- The parts of a draw add up to the need when it fits, and to the room when it does not. No part is more than the unused hold of its source.
- The mean call of the cycle, the first calls after a compaction and a long episode agree with a reference table at full precision. The closed form and its roots agree too.
- A continue from a known context with compaction events is within 0.5% of the phase table of the reference.
- Before the first compaction, a larger start context or one more call does not lower the cost of an episode.
- The closed form agrees with the episode model at `validUpTo` calls and not at one call more. Its roots are zeros of the quadratic, also for a small read weight.
- On a tie, the context plan takes continue, resume, clear, fork and fresh in that order.
- The context plan takes the policy with the lowest cost on a seeded set of inputs. The sign of the gain of a continue and of a parent agrees with its threshold.
- The affinity order is a permutation that keeps each candidate after the first run of the first band in its place.
- The pace of a meter does not give a larger count for a higher meter. A simulated week with one plan each day stays below 100 points on 200 seeded weeks.
- The empty time of a pool agrees with a drain hour by hour on 300 seeded groups of accounts. A drain in a random order does not last longer.
- The value curve of a plan is the sum of the jobs that end by each day, and its changes add up to it.
- The worth of an item with no edge is its own value over the horizon. An added edge does not lower a worth, and the order of the items does not change it.
- In a graph of impacts with no cycle and no group, the gain of an item is the sum of its paths. The edges that come in to all items have the value that the items give.

## Limits

- The claim of a job is its data. The engine does not measure it.
- A nested job that depends on a job outside its tree can deadlock, because the claim of the tree does not hold that job.
- The state keeps each ended record until a `prune` event. A host does the prune, for example one time each hour.
- The single-queue policies do not read the shares of the tree. No policy stops a running job. The tick stops a job only at the end of its loan.
- An ended record has no needs. So `fair-share` and `stride` count the ended jobs of a queue, and `drf` reads only the running trees.
- A tick with a limit of picks does not start a group with more jobs than the rest of the limit.
- Conservative backfill plans with the estimates of the sizes. A run that is longer than its estimate can delay a reservation, as in EASY backfill.
- A reorg of the levels is a plan. The host does each step and tells the engine the new capacity.
- The lease queue policy reads counted amounts only. The measured memory, the conditions and the conflict rules of a broker stay in the broker.
- The time of a run that a loan stopped counts as done work in the estimate of the lease queue, as after a `requeue`.
- A forced start that takes the free amounts lower can end a loan early, also when its reserve covers the start. The stopped job then waits again.
- A later job with a reserve can pass a hold in the room of that reserve. If it still runs at the start of the hold, then the first job waits for it.
- A job whose loan returned runs on. So it can still run at the start of a hold, and then the first job of the lease queue waits for it.
- Conservative backfill gives no place beside a job with a reserve.
- Two ticks of the lease queue at one time read the queue as one tick.
- A hybrid keeps no state between picks. A combinator with a memory across ticks, for example a rotation of its arguments, is not in the package.
- The simulator gives each job one worker, and it takes no nested jobs and no start groups.
- A stream of new jobs has the whole part of its rate on each day, and one more job with the chance of the fraction. It is not a Poisson draw.
- The pool gives each account the same budget. Two accounts with one reset minute are one account in `accountsFromReadings`.
- The roadmap of the repository has the next steps.
