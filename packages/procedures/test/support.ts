/** The shared data of the tests: one small scheduler with a wait, and one call for each procedure. The data are synthetic. */
import {
  accountsFromReadings,
  comparePlans,
  emptyState,
  explain,
  forwardRun,
  levelProblems,
  levelReorg,
  pacePlan,
  parseScenarioPolicy,
  placeJob,
  planPicks,
  planValue,
  policyTable,
  poolOf,
  pruneEnded,
  recordTick,
  replay,
  scenarioRun,
  scenarioScore,
  slope,
  stateAt,
  tick,
  type ForwardInput,
  type Job,
  type LevelTree,
  type PaceInput,
  type PlacementInput,
  type PlanInput,
  type PlanValueInput,
  type PolicySpec,
  type PruneInput,
  type SchedulerEvent,
  type SchedulerState,
} from "@mark1russell7/scheduler";
import { multiqueueOrder, multiqueueReplay, type HistoryJob, type MultiqueueReplayInput } from "@mark1russell7/scheduler/multiqueue";
import { affinityOrder, contextPlan, parentPlans, type ContextPlanInput } from "@mark1russell7/scheduler/context";
import { contextChoice, simulateTopologies, type ContextTerms, type TopologyInput } from "@mark1russell7/scheduler/topology";
import { compareSimulations, fitSizeLaws, replaySimulation, simulate, simulateSpeedups, type SimulationInput } from "@mark1russell7/scheduler/simulate";
import { compareLoads, runLoad, type LoadInput } from "@mark1russell7/scheduler/load";
import { worthEdgesIn, worthOf, worthPaths, type WorthItem } from "@mark1russell7/scheduler/worth";
import type { AffinityInput, CompareInput, ContextChoiceInput, ExplainInput, LoadCompareInput, MultiqueueCallInput, ParentsInput, PoolAccountsInput, PoolInput, ReplayInput, ScenarioPolicyInput, ScenarioRunInput, ScenarioScoresInput, SimulateCompareInput, SimulateSpeedupsInput, SizeFitInput, SlopeInput, StateInput, TableInput, TickInput, WorthCallInput } from "../src/index.ts";

/** A text of the input. The signals of a good call do not hold it. */
export const PRIVATE_TEXT = "synthetic-private-text";

const job = (id: string, queue: string, rest: Partial<Job> = {}): Job => ({
  id: `${PRIVATE_TEXT}/${id}`,
  queue,
  size: 1,
  needs: { workers: 1 },
  deps: [],
  priority: 1,
  affinity: null,
  since: 0,
  ...rest,
});

const policy: PolicySpec = { kind: "multiqueue" };
const empty = emptyState({ queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null }, [{ id: "workers", capacity: 2 }]);
const jobs = [
  job("b1", "build", { affinity: PRIVATE_TEXT }),
  job("b2", "build", { size: { family: "recorded", values: [1, 2, 4] } }),
  job("d1", "docs"),
  job("d2", "docs", { deps: [`${PRIVATE_TEXT}/b1`] }),
];
const state: SchedulerState = { ...empty, waiting: jobs };
const events: SchedulerEvent[] = [
  ...jobs.map((each): SchedulerEvent => ({ type: "submit", at: 0, job: each })),
  { type: "tick", at: 0 },
  { type: "end", at: 10, job: `${PRIVATE_TEXT}/b1` },
  { type: "tick", at: 10 },
];

const tickInput: TickInput = { state, policy, now: 0 };
const replayInput: ReplayInput = { state: empty, policy, events };
// The job d2 depends on b1, so the record of b1 stays. The records of the other two jobs are out of the window.
const ended = ["b1", "old1", "old2"].map((id) => ({ id: `${PRIVATE_TEXT}/${id}`, queue: "build", start: 0, end: 1, done: true }));
const pruneInput: PruneInput = { state: { ...state, waiting: jobs.filter((each) => each !== jobs[0]), ended }, policy: { kind: "stride", params: { windowMs: 5 } }, now: 10, keep: [PRIVATE_TEXT] };
const explainInput: ExplainInput = { state, policy, now: 0 };
const forwardInput: ForwardInput = { state, policy, start: 0, horizonMs: 100, unitMs: 10, lanes: { resource: "workers", lanes: [{ id: "w1" }, { id: "w2" }] } };
const planInput: PlanInput = { ...forwardInput, horizonMs: undefined };
const fifoPlan = planPicks({ ...planInput, policy: { kind: "fifo" } });
const plan = planPicks(planInput);
const compareInput: CompareInput = { base: plan, other: fifoPlan };
const stateInput: StateInput = { plan, at: 15 };
const placeInput: PlacementInput = {
  job: { home: `${PRIVATE_TEXT}/one`, needs: { memory: 4 }, zone: PRIVATE_TEXT },
  machines: [
    { id: `${PRIVATE_TEXT}/one`, zone: PRIVATE_TEXT, capacity: { memory: 8 }, free: { memory: 1 }, roomMs: 60_000, copyMs: 0 },
    { id: `${PRIVATE_TEXT}/two`, zone: PRIVATE_TEXT, capacity: { memory: 8 }, free: { memory: 6 }, roomMs: null, copyMs: 5_000 },
    { id: `${PRIVATE_TEXT}/three`, zone: "outer", capacity: { memory: 8 }, free: { memory: 8 }, roomMs: null, copyMs: 0 },
  ],
};
const { policy: _policy, ...run } = forwardInput;
const tablePolicies: PolicySpec[] = [policy, { kind: "fifo" }, { kind: "lottery" }];
const tableInput: TableInput = { ...run, policies: tablePolicies };
// The parse does not read a field of the block that it does not know, and no signal holds the text of the block.
const scenarioPolicyInput: ScenarioPolicyInput = { policy: { id: "multiqueue", params: { agingHours: 6, speed: 2 }, note: PRIVATE_TEXT } };

// The inputs of the context plan. The ids and the files hold the private text, and no signal holds them.
const weights = { read: 0.05, write: 1.25, output: 5 };
const live = { growth: 1388, output: 618, compaction: { max: 217_000, after: 105_000 } };
const contextPlanInput: ContextPlanInput = {
  calls: 30,
  weights,
  live,
  cacheLifeMinutes: 5,
  // A nested record keeps a field that its schema does not know, and no signal holds it.
  session: { idleMinutes: 1, label: PRIVATE_TEXT } as ContextPlanInput["session"],
  clear: { fixed: 55_000, job: 5_000 },
  fresh: { context: 60_000, cached: 0.34, terms: { ...live, growth: 2125, output: 793 } },
};
const affinityInput: AffinityInput = {
  candidates: [
    { id: `${PRIVATE_TEXT}/cold`, band: 0, calls: 30, files: [`${PRIVATE_TEXT}/x`] },
    { id: `${PRIVATE_TEXT}/warm`, band: 0, calls: 30, files: [`${PRIVATE_TEXT}/a`, `${PRIVATE_TEXT}/b`] },
  ],
  session: { context: 100_000, files: [`${PRIVATE_TEXT}/a`, `${PRIVATE_TEXT}/b`] },
  weights: { read: 1, write: 40, output: 0 },
  spread: 1,
};
const parentsInput: ParentsInput = {
  jobs: [
    { id: `${PRIVATE_TEXT}/p1`, calls: 20, files: [`${PRIVATE_TEXT}/design`, `${PRIVATE_TEXT}/p1`] },
    { id: `${PRIVATE_TEXT}/p2`, calls: 20, files: [`${PRIVATE_TEXT}/design`, `${PRIVATE_TEXT}/p2`] },
    { id: `${PRIVATE_TEXT}/alone`, calls: 20, files: [`${PRIVATE_TEXT}/other`] },
  ],
  weights: { read: 1, write: 40, output: 0 },
  spread: 1,
  fileTokens: 20_000,
};
/** The terms of the context policies of a small synthetic example. */
const context: ContextTerms = {
  cap: { cap: 200_000, post: 100_000 },
  live: { growth: 1_000, output: 500 },
  worker: { start: 50_000, cached: 0.5, growth: 2_000, output: 700 },
  clear: { fixed: 40_000, item: 5_000 },
  fork: { parent: 50_000, item: 5_000 },
};
const topologyInput: TopologyInput = {
  items: [
    { id: `${PRIVATE_TEXT}/i1`, size: "small", repository: PRIVATE_TEXT },
    { id: `${PRIVATE_TEXT}/i2`, size: "large", repository: PRIVATE_TEXT, deps: [`${PRIVATE_TEXT}/i1`] },
  ],
  calls: { small: 20, large: 120 },
  policies: ["T3", "T4", "T7"],
  units: { price: weights, meter: { read: 1, write: 1, output: 1 } },
  context,
  speed: { pace: 1 },
  wip: 2,
  limits: { nonWorkers: 1 },
  runs: 2,
  seed: 1,
};
// The engine does not read a field of the context that it does not know, and no signal holds the text of the field.
const contextChoiceInput: ContextChoiceInput = { calls: 40, context: { ...context, note: PRIVATE_TEXT } as ContextTerms, weights };

/**
 * One procedure with a good input, the value of the plain function, an input that the engine refuses, and the counts of the good call.
 * The policy ids are the value of the attribute `scheduler.policy` of a good call, or `undefined` for a call with no policy.
 */
export interface Case {
  readonly name: "tick" | "replay" | "explain" | "forward" | "picks" | "plan" | "compare" | "state" | "place" | "table" | "scenarioPolicy" | "contextPlan" | "affinity" | "parents" | "topology" | "contextChoice" | "pace" | "pool" | "poolAccounts" | "planValue" | "slope" | "load" | "loadCompare" | "scenarioRun" | "scenarioScores" | "levelCheck" | "levelReorg" | "multiqueue" | "multiqueueReplay" | "worth" | "simulate" | "simulateCompare" | "simulateSpeedups" | "simulateReplay" | "sizeFit" | "prune";
  readonly policyIds?: string | readonly string[];
  readonly input: object;
  readonly expected: () => unknown;
  /** An input that the engine refuses. A procedure that gives the problems of its input as a value has none. */
  readonly refused?: object;
  readonly counts: Readonly<Record<string, number>>;
}

// The queues have the private text as an id. The fair share gives a new tree with equal shares.
const scenarioScoresInput: ScenarioScoresInput = { score: "value-per-size", jobs: [{ id: PRIVATE_TEXT, value: 6, workTime: 4 }, { id: "b", value: 0, workTime: 1 }] };

const scenarioRunInput: ScenarioRunInput = { policy: { id: "fair-share", params: {} }, tree: { queues: [{ id: PRIVATE_TEXT, share: 3 }, { id: "docs", share: 1 }], spill: "docs", last: "rest" } };

const unknownPolicy: PolicySpec = { kind: "no-such-policy" };

/** The input of a pace plan with a measure. The extra field shows that no signal holds a text of a reading. */
const paceInput: PaceInput = {
  window: { start: 0, end: 604_800_000 },
  now: 86_400_000,
  readings: [{ at: 0, used: 0, units: 0 }, Object.assign({ at: 86_400_000, used: 12, units: 2 }, { note: PRIVATE_TEXT })],
  units: 2,
  rule: { max: 6 },
};

const DAY_MS = 86_400_000;
/** A group of two accounts: one with a reading, and one with a use after its reading. The private text is the id of an account. */
const poolInput: PoolInput = {
  accounts: [
    { account: PRIVATE_TEXT, reading: { at: 0, percent: 80, resetsAt: 5 * DAY_MS }, lastUsed: 0 },
    { account: "other", reading: { at: 0, percent: 10, resetsAt: 3 * DAY_MS }, lastUsed: DAY_MS },
  ],
  now: DAY_MS,
  budget: 1000,
  pace: 100,
};
/** A log with the readings of two accounts. The extra field shows that no signal holds a text of a reading. */
const poolAccountsInput: PoolAccountsInput = {
  readings: [{ at: 0, percent: 10, resetsAt: 3 * DAY_MS }, { at: 1, percent: 20, resetsAt: 5 * DAY_MS }, Object.assign({ at: 2, percent: 12, resetsAt: 3 * DAY_MS }, { note: PRIVATE_TEXT })],
  now: DAY_MS,
  lastUse: DAY_MS,
};
const slopeInput: SlopeInput = { series: [1, 3, 3, 9], window: 2 };
const planValueInput: PlanValueInput = { shipped: [{ at: 0, value: 1 }, Object.assign({ at: DAY_MS, value: 2.5 }, { job: PRIVATE_TEXT })], start: 0, days: 3 };

/** A host with two shares. The private text is the id of a share. */
const levelTree: LevelTree = { policies: { host: "in-order" }, boxes: [{ id: "host", level: "host", capacity: 20, shares: [{ id: PRIVATE_TEXT, limit: 12, floor: 4 }, { id: "pool", limit: 6, floor: 2, step: 2 }] }] };
/** The same host with less memory than its floors. The problems of the check name the box only. */
const brokenLevels: LevelTree = { ...levelTree, boxes: levelTree.boxes.map((box) => ({ ...box, capacity: 5 })) };
const levelAsk = { box: "host", share: "pool", amount: 4 };

const HOUR_MS = 3_600_000;
const candidate = (ref: string, queue: string, priority: number, waitHours: number) => ({ ref: `${PRIVATE_TEXT}/${ref}`, queue, priority, repo: PRIVATE_TEXT, since: (48 - waitHours) * HOUR_MS });
/** A first queue and another queue, with an urgent tier and an overdue tier. The limit leaves the last candidate out. */
const historyJob = (id: string, queue: string, priority: number, repo: string): HistoryJob => ({ ref: `${PRIVATE_TEXT}/${id}`, queue, priority, repo, open: [{ from: 0, until: null, since: 0 }], runMs: 10 });
const multiqueueReplayInput: MultiqueueReplayInput = {
  queues: [{ id: "docs", share: 1 }, { id: PRIVATE_TEXT, share: 1 }],
  spill: null,
  jobs: [historyJob("h1", "docs", 0, PRIVATE_TEXT), historyJob("h2", "docs", 2, PRIVATE_TEXT), historyJob("h3", PRIVATE_TEXT, 2, "synthetic-repository")],
  starts: [0, 1, 2, 3].map((at) => ({ at, worker: PRIVATE_TEXT })),
  running: [{ queue: PRIVATE_TEXT, end: 1 }],
  agingMs: 100,
  servedMs: 100,
  overdue: { afterMs: 0, maxPriority: 0 },
};
const multiqueueInput: MultiqueueCallInput = {
  queues: [{ id: "docs", share: 3 }, { id: PRIVATE_TEXT, share: 1, first: true }],
  spill: "docs",
  candidates: [
    candidate("d-urgent", "docs", 0, 1),
    candidate("d1", "docs", 2, 2),
    candidate("d2", "docs", 2, 1),
    candidate("d3", "docs", 3, 1),
    candidate("f-share", PRIVATE_TEXT, 1, 1),
    candidate("f-late", PRIVATE_TEXT, 1, 30),
    candidate("f-urgent", PRIVATE_TEXT, 0, 1),
  ],
  claims: { docs: 1 },
  served: { [PRIVATE_TEXT]: 2 },
  warm: [PRIVATE_TEXT],
  now: 48 * HOUR_MS,
  agingMs: 24 * HOUR_MS,
  overdue: [{ afterMs: 0, maxPriority: 0 }, { afterMs: 24 * HOUR_MS, maxPriority: 1 }],
  limit: 6,
};

/** A graph with an item edge and a group edge. The private text is in each ref and in the id of the group. */
const worthItems: WorthItem[] = [
  { ref: `${PRIVATE_TEXT}/w1`, value: 1, hours: 8, speeds: [{ to: `${PRIVATE_TEXT}/w2`, factor: 2 }, { to: PRIVATE_TEXT, factor: 1.5 }] },
  { ref: `${PRIVATE_TEXT}/w2`, value: 5, valueOnce: 3, hours: 20, groups: [{ id: PRIVATE_TEXT, share: 0.5 }], speeds: [{ to: `${PRIVATE_TEXT}/w3`, factor: 4 }] },
  { ref: `${PRIVATE_TEXT}/w3`, value: 9, hours: 40, groups: [{ id: PRIVATE_TEXT, share: 1 }] },
];
const worthInput: WorthCallInput = { items: worthItems, horizonDays: 20, options: { damping: 0.5 }, detail: { ref: `${PRIVATE_TEXT}/w2`, limit: 5 } };

/** A small load with one job in each burst. The private text is the id of a queue, a stream and a kind. */
const loadInput: LoadInput = {
  resources: [{ id: "memory", capacity: 8 }],
  resource: "memory",
  tree: { queues: [{ id: PRIVATE_TEXT, share: 1 }], spill: null },
  streams: [{ id: PRIVATE_TEXT, burstsPerHour: 12, kinds: [{ id: PRIVATE_TEXT, share: 1, durationMs: { law: { family: "lognormal", mu: 13, sigma: 0.5 } }, use: { law: 3 }, useOfLease: { law: 0.75 } }, { id: "large", share: 1, durationMs: { law: 1000 }, use: { law: 9 } }] }],
  policy: { kind: "shortest-job" },
  horizonMs: 2 * HOUR_MS,
  seed: 1,
};
const { policy: _loadPolicy, ...anyLoad } = loadInput;
const loadCompareInput: LoadCompareInput = { ...anyLoad, policies: [{ label: PRIVATE_TEXT, policy: { kind: "fifo" } }, { label: "hold", policy: { kind: "lease-queue" }, reservation: { afterMs: 0 } }] };

/** A simulation with each option: a review, a speedup edge, a stream, a tree and a list of worths. The private text is in each id. */
const simulateInput: SimulationInput = {
  jobs: [
    { id: `${PRIVATE_TEXT}/s1`, size: "small", value: 1, group: PRIVATE_TEXT, queue: PRIVATE_TEXT },
    { id: `${PRIVATE_TEXT}/s2`, size: 2, value: 3, deps: [`${PRIVATE_TEXT}/s1`], group: PRIVATE_TEXT, queue: PRIVATE_TEXT },
    { id: `${PRIVATE_TEXT}/s3`, size: "small", value: 2, priority: 1, queue: "docs" },
  ],
  sizes: { small: { median: 1, spread: 0.5 } },
  workers: [{ day: 0, count: 1 }, { day: 5, count: 2 }],
  horizonDays: 20,
  policy,
  runs: 4,
  seed: 7,
  review: { delay: { median: 0.5, spread: 0.2 }, fixChance: 0.3, fixDelay: { median: 0.2, spread: 0 } },
  speedups: [{ job: `${PRIVATE_TEXT}/s1`, factor: 2, target: { kind: "workers" } }],
  arrivals: [{ id: `${PRIVATE_TEXT}/new`, rate: 0.5, size: "small", queue: "docs" }],
  tree: { queues: [{ id: PRIVATE_TEXT, share: 2 }, { id: "docs", share: 1 }], spill: null },
  worthOf: [`${PRIVATE_TEXT}/s1`],
};
const { policy: _simulated, ...simulationRun } = simulateInput;
const simulateCompareInput: SimulateCompareInput = { ...simulationRun, policies: [{ label: PRIVATE_TEXT, policy }, { label: "first", policy: { kind: "fifo" } }] };
const simulateSpeedupsInput: SimulateSpeedupsInput = {
  ...simulateInput,
  variants: [{ label: PRIVATE_TEXT, speedups: [] }, { label: "same", speedups: simulateInput.speedups ?? [] }],
};
const sizeFitInput: SizeFitInput = { records: [{ size: PRIVATE_TEXT, days: 1 }, { size: PRIVATE_TEXT, days: 3 }, { size: "one", days: 2 }] };

/** One case for each procedure. */
export const CASES: readonly Case[] = [
  {
    name: "tick",
    policyIds: "multiqueue",
    input: tickInput,
    expected: () => tick(state, policy, 0),
    refused: { ...tickInput, policy: unknownPolicy },
    counts: { "scheduler.jobs.waiting": 4, "scheduler.jobs.running": 0, "scheduler.picks": 2, "scheduler.loans.given": 0, "scheduler.loans.ended": 0, "scheduler.loans.stopped": 0 },
  },
  {
    name: "replay",
    policyIds: "multiqueue",
    input: replayInput,
    expected: () => replay(empty, policy, events),
    refused: { ...replayInput, events: [{ type: "end", at: 0, job: "no-such-job" }] },
    counts: { "scheduler.jobs.waiting": 0, "scheduler.jobs.running": 0, "scheduler.events": 7, "scheduler.picks": 3, "scheduler.loans.given": 0, "scheduler.loans.ended": 0, "scheduler.loans.stopped": 0 },
  },
  {
    name: "prune",
    policyIds: "stride",
    input: pruneInput,
    expected: () => pruneEnded(pruneInput),
    refused: { ...pruneInput, policy: unknownPolicy },
    counts: { "scheduler.records": 3, "scheduler.records.removed": 2 },
  },
  {
    name: "explain",
    policyIds: "multiqueue",
    input: explainInput,
    expected: () => explain(state, 0, { policy }),
    refused: { ...explainInput, policy: unknownPolicy },
    counts: { "scheduler.jobs.waiting": 4, "scheduler.jobs.running": 0, "scheduler.cycles": 0, "scheduler.jobs.stuck": 0 },
  },
  {
    name: "forward",
    policyIds: "multiqueue",
    input: forwardInput,
    expected: () => forwardRun(forwardInput),
    refused: { ...forwardInput, horizonMs: -1 },
    counts: { "scheduler.jobs.waiting": 4, "scheduler.jobs.running": 0, "scheduler.picks": 4, "scheduler.loans.given": 0, "scheduler.loans.ended": 0, "scheduler.loans.stopped": 0, "scheduler.jobs.unplanned": 0 },
  },
  {
    name: "picks",
    policyIds: "multiqueue",
    input: tickInput,
    expected: () => recordTick(state, policy, 0),
    refused: { ...tickInput, policy: unknownPolicy },
    counts: { "scheduler.jobs.waiting": 4, "scheduler.jobs.running": 0, "scheduler.picks": 2, "scheduler.loans.given": 0, "scheduler.loans.ended": 0, "scheduler.loans.stopped": 0, "scheduler.jobs.passed": 1 },
  },
  {
    name: "plan",
    policyIds: "multiqueue",
    input: planInput,
    expected: () => planPicks(planInput),
    refused: { ...planInput, horizonMs: -1 },
    counts: { "scheduler.jobs.waiting": 4, "scheduler.jobs.running": 0, "scheduler.picks": 4, "scheduler.loans.given": 0, "scheduler.jobs.passed": 1, "scheduler.jobs.unplanned": 0 },
  },
  {
    name: "compare",
    input: compareInput,
    expected: () => comparePlans(plan, fifoPlan),
    refused: { base: { ...plan, picks: [...plan.picks, ...plan.picks] }, other: fifoPlan },
    counts: { "scheduler.picks.base": 4, "scheduler.picks.other": 4, "scheduler.changes": 3 },
  },
  {
    name: "state",
    input: stateInput,
    expected: () => stateAt(plan, 15),
    refused: { ...stateInput, plan: { ...plan, picks: [...plan.picks, ...plan.picks] } },
    counts: { "scheduler.picks": 4, "scheduler.jobs.unplanned": 0, "scheduler.jobs.backlog": 0, "scheduler.jobs.queued": 0, "scheduler.jobs.working": 2, "scheduler.jobs.done": 2 },
  },
  {
    name: "place",
    input: placeInput,
    expected: () => placeJob(placeInput),
    refused: { ...placeInput, machines: [...placeInput.machines, ...placeInput.machines] },
    counts: { "scheduler.machines": 3, "scheduler.machines.room": 1, "scheduler.machines.refused": 1, "scheduler.jobs.moved": 1, "scheduler.jobs.unplaced": 0 },
  },
  {
    name: "table",
    policyIds: ["multiqueue", "fifo", "lottery"],
    input: tableInput,
    expected: () => policyTable(run, tablePolicies),
    refused: { ...tableInput, policies: [policy, unknownPolicy] },
    counts: { "scheduler.jobs.waiting": 4, "scheduler.jobs.running": 0, "scheduler.policies": 3, "scheduler.picks": 12 },
  },
  {
    name: "scenarioPolicy",
    input: scenarioPolicyInput,
    expected: () => parseScenarioPolicy(scenarioPolicyInput.policy),
    counts: { "scheduler.problems": 1 },
  },
  {
    name: "scenarioRun",
    input: scenarioRunInput,
    expected: () => scenarioRun(scenarioRunInput.policy, scenarioRunInput.tree),
    refused: { ...scenarioRunInput, policy: { id: "multiqueue", params: {} } },
    counts: { "scheduler.queues": 2, "scheduler.policy.params": 2 },
  },
  {
    name: "scenarioScores",
    input: scenarioScoresInput,
    expected: () => ({ score: "value-per-size", formula: "value / workTime", jobs: scenarioScoresInput.jobs.map((job) => ({ id: job.id, score: scenarioScore("value-per-size", job) })) }),
    refused: { ...scenarioScoresInput, score: "worth-per-size" },
    counts: { "scheduler.jobs": 2, "scheduler.scores.zero": 1 },
  },
  {
    name: "contextPlan",
    input: contextPlanInput,
    expected: () => contextPlan(contextPlanInput),
    refused: { ...contextPlanInput, calls: -1 },
    counts: { "scheduler.context.calls": 30, "scheduler.context.policies": 3, "scheduler.context.choice": 2, "scheduler.context.margin": contextPlan(contextPlanInput).margin },
  },
  {
    name: "affinity",
    input: affinityInput,
    expected: () => affinityOrder(affinityInput.candidates, affinityInput.session, affinityInput),
    refused: { ...affinityInput, spread: 2 },
    counts: { "scheduler.jobs.candidates": 2, "scheduler.jobs.moved": 1 },
  },
  {
    name: "parents",
    input: parentsInput,
    expected: () => parentPlans(parentsInput.jobs, parentsInput),
    refused: { ...parentsInput, jobs: [...parentsInput.jobs, ...parentsInput.jobs] },
    counts: { "scheduler.jobs": 3, "scheduler.groups": 1, "scheduler.groups.parent": 1 },
  },
  {
    name: "topology",
    input: topologyInput,
    expected: () => simulateTopologies(topologyInput),
    refused: { ...topologyInput, policies: ["T0"] },
    counts: { "scheduler.items": 2, "scheduler.policies": 3, "scheduler.runs": 2, "scheduler.rows": 3 },
  },
  {
    name: "contextChoice",
    input: contextChoiceInput,
    expected: () => contextChoice(40, context, weights),
    refused: { ...contextChoiceInput, calls: -1 },
    counts: { "scheduler.item.calls": 40, "scheduler.policies": 4 },
  },
  {
    name: "pace",
    input: paceInput,
    expected: () => pacePlan(paceInput),
    refused: { ...paceInput, now: 604_800_000 },
    counts: { "scheduler.pace.readings": 2, "scheduler.pace.count": 2, "scheduler.pace.used": 12, "scheduler.pace.lead": pacePlan(paceInput).lead },
  },
  {
    name: "pool",
    input: poolInput,
    expected: () => poolOf(poolInput.accounts, poolInput),
    refused: { ...poolInput, accounts: [...poolInput.accounts, ...poolInput.accounts] },
    counts: { "scheduler.pool.accounts": 2, "scheduler.pool.unknown": 1, "scheduler.pool.left": poolOf(poolInput.accounts, poolInput).left, "scheduler.pool.capacity": 2000, "scheduler.pool.empty": 1 },
  },
  {
    name: "poolAccounts",
    input: poolAccountsInput,
    expected: () => ({ accounts: accountsFromReadings(poolAccountsInput.readings, poolAccountsInput) }),
    refused: { ...poolAccountsInput, weekMs: 0 },
    counts: { "scheduler.pool.readings": 3, "scheduler.pool.accounts": 2 },
  },
  {
    name: "planValue",
    input: planValueInput,
    expected: () => planValue(planValueInput),
    refused: { ...planValueInput, days: -1 },
    counts: { "scheduler.jobs": 2, "scheduler.value.days": 3, "scheduler.value.total": 3.5 },
  },
  {
    name: "slope",
    input: slopeInput,
    expected: () => ({ slope: slope(slopeInput.series, slopeInput.window) }),
    refused: { ...slopeInput, window: 0 },
    counts: { "scheduler.slope.entries": 4, "scheduler.slope.window": 2 },
  },
  {
    name: "levelCheck",
    input: brokenLevels,
    expected: () => ({ problems: levelProblems(brokenLevels) }),
    counts: { "scheduler.level.boxes": 1, "scheduler.level.shares": 2, "scheduler.level.problems": 1 },
  },
  {
    name: "levelReorg",
    input: { tree: levelTree, ask: levelAsk },
    expected: () => levelReorg(levelTree, levelAsk),
    refused: { tree: brokenLevels, ask: levelAsk },
    counts: { "scheduler.level.boxes": 1, "scheduler.level.shares": 2, "scheduler.level.amount": 4, "scheduler.level.steps": 2, "scheduler.level.short": 0 },
  },
  {
    name: "multiqueue",
    policyIds: "multiqueue",
    input: multiqueueInput,
    expected: () => ({ picks: multiqueueOrder(multiqueueInput, 6) }),
    refused: { ...multiqueueInput, spill: "no-such-queue" },
    counts: { "scheduler.queues": 2, "scheduler.queues.first": 1, "scheduler.jobs.candidates": 7, "scheduler.picks": 6, "scheduler.picks.urgent": 2, "scheduler.picks.overdue": 1, "scheduler.picks.share": 3 },
  },
  {
    name: "multiqueueReplay",
    policyIds: "multiqueue",
    input: multiqueueReplayInput,
    expected: () => multiqueueReplay(multiqueueReplayInput),
    refused: { ...multiqueueReplayInput, starts: [...multiqueueReplayInput.starts].reverse() },
    counts: { "scheduler.queues": 2, "scheduler.jobs": 3, "scheduler.starts": 4, "scheduler.picks": 3, "scheduler.picks.urgent": 1, "scheduler.picks.overdue": 0, "scheduler.picks.share": 2, "scheduler.picks.switched": 2, "scheduler.starts.idle": 1 },
  },
  {
    name: "worth",
    input: worthInput,
    expected: () => {
      const result = worthOf(worthItems, 20, { damping: 0.5 });
      const ref = `${PRIVATE_TEXT}/w2`;
      return { ...result, detail: { ref, paths: worthPaths(worthItems, ref, 20, { damping: 0.5, limit: 5 }), edgesIn: worthEdgesIn(worthItems, ref, result) } };
    },
    refused: { ...worthInput, items: [...worthItems, ...worthItems] },
    counts: { "scheduler.items": 3, "scheduler.edges": 3, "scheduler.worth.steps": 3, "scheduler.worth.converged": 1, "scheduler.worth.capped": 0 },
  },
  {
    name: "load",
    policyIds: "shortest-job",
    input: loadInput,
    expected: () => runLoad(loadInput),
    refused: { ...loadInput, resource: "disk" },
    counts: { "scheduler.streams": 1, "scheduler.load.hours": 2, "scheduler.jobs": 17, "scheduler.waiting": 0, "scheduler.load.refused": 10, "scheduler.loans.given": 0, "scheduler.loans.stopped": 0 },
  },
  {
    name: "loadCompare",
    policyIds: ["fifo", "lease-queue"],
    input: loadCompareInput,
    expected: () => ({ rows: compareLoads(anyLoad, loadCompareInput.policies) }),
    refused: { ...loadCompareInput, horizonMs: 0 },
    counts: { "scheduler.streams": 1, "scheduler.load.hours": 2, "scheduler.policies": 2, "scheduler.jobs": 17 },
  },
  {
    name: "simulate",
    policyIds: "multiqueue",
    input: simulateInput,
    expected: () => simulate(simulateInput),
    refused: { ...simulateInput, worthOf: ["no-such-job"] },
    counts: { "scheduler.jobs": 3, "scheduler.runs": 4, "scheduler.streams": 1, "scheduler.groups": 1, "scheduler.jobs.valued": 1 },
  },
  {
    name: "simulateCompare",
    policyIds: ["multiqueue", "fifo"],
    input: simulateCompareInput,
    expected: () => ({ rows: compareSimulations(simulateInput, simulateCompareInput.policies) }),
    refused: { ...simulateCompareInput, policies: [] },
    counts: { "scheduler.jobs": 3, "scheduler.runs": 4, "scheduler.streams": 1, "scheduler.policies": 2, "scheduler.rows": 2 },
  },
  {
    name: "simulateSpeedups",
    policyIds: "multiqueue",
    input: simulateSpeedupsInput,
    expected: () => simulateSpeedups(simulateInput, simulateSpeedupsInput.variants),
    refused: { ...simulateSpeedupsInput, variants: [...simulateSpeedupsInput.variants, { label: "same", speedups: [] }] },
    counts: { "scheduler.jobs": 3, "scheduler.runs": 4, "scheduler.streams": 1, "scheduler.variants": 2, "scheduler.rows": 2, "scheduler.runs.equal": 4 },
  },
  {
    name: "simulateReplay",
    policyIds: "multiqueue",
    input: { record: simulate(simulateInput).record, input: simulateInput },
    expected: () => replaySimulation(simulate(simulateInput).record, simulateInput),
    counts: { "scheduler.jobs": 3, "scheduler.runs": 4, "scheduler.streams": 1, "scheduler.replay.same": 1, "scheduler.problems": 0 },
  },
  {
    name: "sizeFit",
    input: sizeFitInput,
    expected: () => fitSizeLaws(sizeFitInput.records),
    counts: { "scheduler.sizes": 3, "scheduler.classes": 1, "scheduler.classes.skipped": 1 },
  },
];

/** The cases with an input that the engine refuses. */
export const REFUSED_CASES: readonly (Case & { readonly refused: object })[] = CASES.filter((entry): entry is Case & { readonly refused: object } => entry.refused !== undefined);
