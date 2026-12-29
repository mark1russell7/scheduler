/**
 * One or more full documents for the schema of each input and each output. A full document has each optional field, and
 * the documents of a schema have each value of its enumerations. The type of a document is the type of the engine, so a new
 * necessary field is an error of the compiler. The data are synthetic.
 */
import type { Explanation, Job, PassReason, PickLevel, PolicySpec, QueueTree, SchedulerEvent, SchedulerState } from "@mark1russell7/scheduler";
import type { ContextTerms, TopologyPoint } from "@mark1russell7/scheduler/topology";
import type { LoadInput, LoadScore } from "@mark1russell7/scheduler/load";
import type { Simulation, SimulationInput } from "@mark1russell7/scheduler/simulate";
import type * as z from "zod";
import {
  affinityInputSchema,
  affinityOutputSchema,
  contextPlanInputSchema,
  contextPlanOutputSchema,
  levelCheckOutputSchema,
  levelReorgInputSchema,
  levelReorgOutputSchema,
  levelTreeSchema,
  loadCompareInputSchema,
  loadCompareOutputSchema,
  loadInputSchema,
  loadOutputSchema,
  multiqueueInputSchema,
  multiqueueOutputSchema,
  paceInputSchema,
  paceOutputSchema,
  parentsInputSchema,
  parentsOutputSchema,
  planValueInputSchema,
  planValueOutputSchema,
  poolAccountsInputSchema,
  poolAccountsOutputSchema,
  poolInputSchema,
  poolOutputSchema,
  scenarioRunInputSchema,
  scenarioRunOutputSchema,
  scenarioScoresInputSchema,
  scenarioScoresOutputSchema,
  simulateCompareInputSchema,
  simulateCompareOutputSchema,
  simulateInputSchema,
  simulateOutputSchema,
  simulateReplayInputSchema,
  simulateReplayOutputSchema,
  simulateSpeedupsInputSchema,
  simulateSpeedupsOutputSchema,
  sizeFitInputSchema,
  sizeFitOutputSchema,
  worthInputSchema,
  worthOutputSchema,
  pruneInputSchema,
  pruneOutputSchema,
} from "../src/index.ts";
import { slopeInputSchema, slopeOutputSchema } from "../src/slope.ts";
import {
  compareInputSchema,
  compareOutputSchema,
  contextChoiceInputSchema,
  contextChoiceOutputSchema,
  explainInputSchema,
  explainOutputSchema,
  forwardInputSchema,
  forwardOutputSchema,
  picksOutputSchema,
  placeInputSchema,
  placeOutputSchema,
  planInputSchema,
  planSchema,
  replayInputSchema,
  scenarioPolicyOutputSchema,
  stateInputSchema,
  stateOutputSchema,
  tableInputSchema,
  tableOutputSchema,
  tickInputSchema,
  tickOutputSchema,
  topologyInputSchema,
  topologyOutputSchema,
} from "../src/schemas.ts";

/** A schema with its full documents. */
export interface SchemaDocuments {
  readonly name: string;
  readonly schema: z.ZodType;
  readonly documents: readonly unknown[];
}

const full = <T>(name: string, schema: z.ZodType<T>, ...documents: readonly T[]): SchemaDocuments => ({ name, schema, documents });

const sizes: Job["size"][] = [
  3,
  { family: "lognormal", mu: 1, sigma: [0.2, 0.5] },
  { family: "pareto", scale: 1, shape: [2, 3] },
  { family: "zipf", n: 5, exponent: 1 },
  { family: "beta", a: 2, b: 3 },
  { family: "mixture", parts: [{ weight: 1, part: { family: "recorded", values: [3] } }] },
  { family: "recorded", values: [1, 2] },
];

/** A load with each optional field, less its policy. */
const anyLoad: Omit<LoadInput, "policy"> = {
  resources: [{ id: "memory", capacity: 8 }],
  resource: "memory",
  capacitySteps: [{ at: 1, capacity: 9 }],
  tree: { queues: [{ id: "q", share: 1 }], spill: null },
  streams: [{ id: "s", burstsPerHour: 2, more: 0.5, maxJobs: 3, gapMs: 10, kinds: [{ id: "k", share: 1, durationMs: { law: 5, min: 1, max: 9 }, use: { law: 2 }, useOfLease: { law: 0.5 }, needs: { cores: { law: 1 } }, claimOfLease: { law: 2 }, reserve: 1, loanMs: 10 }] }],
  lease: { step: 2, min: 1 },
  timeError: 0.5,
  priorities: [{ priority: 1, chance: 0.1 }],
  priority: 5,
  reservation: { afterMs: 3 },
  horizonMs: 100,
  sampleMs: 10,
  largeFrom: 4,
  seed: 1,
};
const loadScore: LoadScore = { jobs: 1, finished: 1, waiting: 0, refused: 0, waitMeanMs: 1, waitP95Ms: 1, waitMaxMs: 1, large: 1, largeWaitMeanMs: 1, useOfCapacity: 0.5, unusedLease: 0.5, overMs: 0, loans: { given: 3, returned: 1, expired: 1, early: 1, lostMs: 5 } };

const poolAccounts = [{ account: "a", reading: { at: 1, percent: 2, resetsAt: 9 }, lastUsed: 1 }];

const jobOf = (size: Job["size"], i: number): Job => ({
  id: `j${i}`,
  queue: "a",
  size,
  needs: { cpu: 1 },
  deps: ["j0"],
  priority: 1,
  affinity: "k",
  since: 5,
  deadline: 90,
  score: 2,
  parent: "j0",
  claim: { cpu: 2 },
  group: "g",
  reserve: { cpu: 1 },
  loanMs: 50,
});
const oneJob = jobOf(1, 9);

const tree: QueueTree = { queues: [{ id: "a", share: 1, queues: [{ id: "a.x", share: 2 }], spill: "a.x", first: true }], spill: "a", last: "rest" };

const state: SchedulerState = {
  resources: [{ id: "cpu", capacity: 4 }],
  tree,
  waiting: sizes.map(jobOf),
  running: [{ job: oneJob, start: 1, loan: { amounts: { cpu: 1 }, until: 51 } }],
  ended: [{ id: "old", queue: "a", start: 1, end: 2, done: true }],
  warm: ["k"],
  seed: 1,
  ticks: 2,
  reservation: { afterMs: 10 },
  lendable: { cpu: 1 },
};

const policy: PolicySpec = { kind: "multiqueue", params: { agingMs: 1, name: "x", on: true } };

const events: SchedulerEvent[] = [
  { type: "submit", at: 0, job: oneJob },
  { type: "end", at: 1, job: "j9" },
  { type: "requeue", at: 2, job: "j9" },
  { type: "cancel", at: 2, job: "j9" },
  { type: "capacity", at: 3, resource: "cpu", capacity: 2 },
  { type: "lendable", at: 3, amounts: { cpu: 1 } },
  { type: "warm", at: 4, keys: ["k"] },
  { type: "prune", at: 5, before: 4, keep: ["old"] },
  { type: "tick", at: 5 },
];

const run = {
  state,
  start: 0,
  horizonMs: 100,
  unitMs: 10,
  durations: { kind: "quantile", p: 0.5 },
  lanes: { resource: "cpu", lanes: [{ id: "w1", warm: "k" }] },
  ends: { j9: 40 },
  outside: { other: 50 },
} as const;
const drawn = { ...run, durations: { kind: "draw", seed: 7 } } as const;

const levels: PickLevel[] = [
  { queue: "a", target: 1, load: 0, aging: 0.5, tier: "urgent" },
  { queue: "a.x", target: 1, load: 0, aging: 0, tier: "overdue" },
];
const pick = { tick: 1, at: 2, job: "j1", queue: "a", levels, loan: { cpu: 1 } };
const loanEnds = (["returned", "expired", "early"] as const).map((end) => ({ tick: 1, at: 2, job: "j1", queue: "a", end, afterPicks: 0 }));

const passReasons: PassReason[] = [
  { kind: "capacity", resource: "cpu", claim: 5, capacity: 4 },
  { kind: "room", resource: "cpu", amount: 2, free: 1 },
  { kind: "safe-order" },
  { kind: "reservation", job: "j1" },
  { kind: "loan", job: "j0" },
  { kind: "group", group: "g", jobs: ["j2"] },
  { kind: "policy" },
];
const record = {
  tick: 1,
  at: 2,
  job: "j1",
  queue: "a",
  worker: "w1",
  rule: { policy: "multiqueue", params: { agingMs: 1 }, levels, chosen: "shares", choices: 2 },
  loan: { cpu: 1 },
  passed: [{ job: "j2", queue: "a", since: 0, reasons: passReasons }],
};

const edgeKinds = ["dependency", "parent", "nested", "room", "reservation", "group"] as const satisfies readonly Explanation["edges"][number]["kind"][];
const explanation: Explanation = {
  now: 1,
  waits: [{ job: "j1", reasons: [{ kind: "dependency", job: "j0" }, { kind: "parent", job: "j0" }, ...passReasons] }],
  starts: ["j3"],
  reservation: "j1",
  order: ["j1"],
  unsafe: ["j2"],
  edges: edgeKinds.map((kind) => ({ from: "j1", to: "j2", kind })),
  cycles: [["j1", "j2"]],
  stuck: ["j1"],
};

const unplanned = [
  { job: "j4", reason: { kind: "outside", jobs: ["other"] } },
  { job: "j5", reason: { kind: "late", jobs: ["j1"] } },
  { job: "j6", reason: { kind: "parent", jobs: ["j4"] } },
  { job: "j6", reason: { kind: "horizon" } },
] as const;

const times = { job: "j1", queue: "a", worker: "w1", since: 0, at: 1, end: 2 };
const slot = { rank: 1, worker: "w1", start: 1, end: 2 };
const comparedPlan = { picks: [{ job: "j1", rank: 1, worker: "w1", at: 1, end: 2 }] };
const changeKinds = ["same", "earlier", "later", "worker", "end", "order", "added", "dropped"] as const;
const places = ["backlog", "queue", "worker", "done"] as const;

const amounts = { cpu: 4 };
const machine = { id: "m1", zone: "z", capacity: amounts, free: amounts, roomMs: 5, copyMs: 2 };
const fits = ["room", "wait", "unknown", "zone", "small"] as const;
const causes = ["home-room", "home-wait", "earlier", "none"] as const;

const tokenWeights = { read: 0.1, write: 1.25, output: 5 };
const terms = { growth: { head: 3, headCalls: 2, tail: 1 }, output: 5, compaction: { max: 200, after: 100, expiry: 2 } };

const head = { calls: 2, growth: 3 };
const context: ContextTerms = {
  cap: { cap: 200, post: 100, expiry: 10, summary: 5 },
  live: { growth: 1, output: 2, head },
  worker: { start: 50, cached: 0.5, growth: 2, output: 7, head },
  clear: { fixed: 40, item: 5 },
  fork: { parent: 50, item: 5, growth: { growth: 1, output: 2, head } },
  coldCalls: { fresh: 1, clear: 2, fork: 3 },
};
const pointOf = (wipPerSession: TopologyPoint["wipPerSession"]): TopologyPoint => ({
  sessionKey: "repository",
  sessionsPerKey: "one",
  sessionLife: "long",
  contextPolicy: "clear",
  workerKind: "headless",
  wipPerSession,
  classes: "one",
  pick: "key-queue",
});
const band = { p10: 1, p50: 2, p90: 3 };

const levelPolicies = { rack: "fixed", host: "in-order", vm: "most-room", job: "fixed" } as const;
const levelTree = {
  policies: levelPolicies,
  boxes: (["rack", "host", "vm", "job"] as const).map((level) => ({ id: level, level, capacity: 9, reserve: 1, shares: [{ id: "s", limit: 4, floor: 2, step: 2, box: "child" }] })),
};

const tiers = [{ afterMs: 0, maxPriority: 0 }, { afterMs: 5, maxPriority: 1 }];
const flatCandidate = { ref: "c1", queue: "a", priority: 0, repo: "r", affinity: 0.5, since: 1 };
const multiqueue = { queues: [{ id: "a", share: 1, first: true }], spill: "a", candidates: [flatCandidate], ranked: true, claims: { a: 1 }, served: { a: 2 }, warm: ["r"], now: 5, agingMs: 1, limit: 3 };

/** The full documents of each schema with a known shape. The input of `scheduler.scenarioPolicy` takes a block of any form, so it is not here. */
const simulationRun: Omit<SimulationInput, "policy"> = {
  jobs: [{ id: "j1", size: "S", value: 1, deps: ["j0"], group: "g", queue: "a", priority: 1, deadline: 9, since: -1 }, { id: "j0", size: 2 }],
  sizes: { S: { median: 1, spread: 0.5 } },
  workers: [{ day: 0, count: 2 }],
  horizonDays: 10,
  runs: 3,
  seed: 1,
  review: { delay: { median: 1, spread: 0 }, fixChance: 0.5, fixDelay: { median: 1, spread: 0 }, maxRounds: 2 },
  speedups: [{ kind: "workers" as const }, { kind: "queue" as const, queue: "a" }, { kind: "group" as const, group: "g" }, { kind: "review" as const }].map((target) => ({ job: "j0", factor: 2, target })),
  arrivals: [{ id: "new", rate: 1, size: "S", value: 1, queue: "a", group: "g", priority: 1 }],
  tree: { queues: [{ id: "a", share: 1 }], spill: null },
  worthDays: 5,
  worthOf: ["j1"],
  window: 3,
  keepRuns: true,
};
const interval = { estimate: 1, low: 0.5, high: 2, level: 0.95, n: 3 };
const dayBands = [{ p10: 1, p50: 2, p90: 3 }];
const valueCurve = { days: [0], value: dayBands, velocity: dayBands, acceleration: dayBands };
const simulation: Simulation = {
  curve: valueCurve,
  volume: interval,
  groups: [{ group: "g", p50: 1, p80: 2, finished: 1, chain: { j1: 1 } }, { group: "late", p50: null, p80: null, finished: 0, chain: {} }],
  critical: { j1: 1 },
  worth: [{ job: "j1", ...interval }],
  record: { schema: "scheduler-simulation/1", input: "hash", policy, seed: 1, seeds: [5], horizonDays: 10, worthDays: 5, curve: valueCurve, volume: interval, worth: [{ job: "j1", ...interval }] },
  runs: [{ seed: 5, starts: { j1: 1, j0: null }, ships: { j1: 2, j0: null }, volume: 4 }],
};

export const SCHEMA_DOCUMENTS: readonly SchemaDocuments[] = [
  full("the input of tick", tickInputSchema, { state, policy, now: 1 }),
  full("the output of tick", tickOutputSchema, { picks: [pick], state, loanEnds }),
  full("the input of replay", replayInputSchema, { state, policy, events }),
  full("the input of prune", pruneInputSchema, { state, policy, now: 5, keep: ["old"] }),
  full("the output of prune", pruneOutputSchema, { event: { type: "prune", at: 5, before: 4, keep: ["old"] }, removed: 1, state }),
  full("the input of explain", explainInputSchema, { state, policy, now: 1 }),
  full("the output of explain", explainOutputSchema, explanation),
  full("the input of forward", forwardInputSchema, { ...run, policy }, { ...drawn, policy }),
  full("the output of forward", forwardOutputSchema, { picks: [{ rank: 1, job: "j1", queue: "a", lane: "w1", start: 1, end: 2, levels, loan: { cpu: 1 } }], stopped: [{ job: "j1", queue: "a", lane: "w1", start: 0, end: 1 }], loanEnds, ends: { j1: 2 }, unplanned, horizonEnd: 100, state }),
  full("the output of picks", picksOutputSchema, { picks: [pick], state, loanEnds, records: [record] }),
  full("the input of plan", planInputSchema, { ...run, policy }),
  full("the output of plan", planSchema, { start: 0, horizonEnd: 100, running: [times], picks: [{ ...record, rank: 1, since: 0, end: 5 }], unplanned }),
  full("the input of state", stateInputSchema, { plan: { start: 0, running: [times], picks: [times], unplanned: [{ job: "j4" }] }, at: 1 }),
  full("the output of state", stateOutputSchema, { at: 1, jobs: places.map((place) => ({ job: "j1", place, queue: "a", worker: "w1" })), counts: { backlog: 1, queue: 1, worker: 1, done: 1 } }),
  full("the input of place", placeInputSchema, { job: { home: "m1", needs: amounts, zone: "z" }, machines: [machine] }),
  full("the output of place", placeOutputSchema, ...causes.map((cause) => ({ machine: "m1", cause, readyMs: 1, options: fits.map((fit) => ({ machine: "m1", fit, readyMs: 1 })) }))),
  full("the input of table", tableInputSchema, { ...run, policies: [policy] }),
  full("the output of table", tableOutputSchema, [{ policy, started: 1, unplanned: 2, waits: { count: 1, mean: 2, p50: 2, p95: 3, max: 4 }, spanMs: 5, use: { cpu: 0.5 } }]),
  full("the input of compare", compareInputSchema, { base: comparedPlan, other: comparedPlan }),
  full("the output of compare", compareOutputSchema, {
    changes: changeKinds.map((kind) => ({ job: "j1", kind, base: slot, other: slot, shiftMs: 1, rankShift: 1 })),
    counts: { same: 1, earlier: 1, later: 1, worker: 1, end: 1, order: 1, added: 1, dropped: 1 },
  }),
  full("the output of scenarioPolicy", scenarioPolicyOutputSchema, { policy: { id: "fair-share", params: { agingHours: 1 } }, id: "fair-share", problems: ["a problem"] }),
  full("the input of scenarioRun", scenarioRunInputSchema, { policy: { id: "multiqueue", params: { agingHours: 1 } }, tree }),
  full("the output of scenarioRun", scenarioRunOutputSchema, { policy, tree }),
  full("the input of scenarioScores", scenarioScoresInputSchema, { score: "value-per-size", jobs: [{ id: "a", value: 1, worth: 2, priorityWeight: 3, dependents: 1, workTime: 4, sizeWeight: 2, tokens: 5 }] }),
  full("the output of scenarioScores", scenarioScoresOutputSchema, { score: "value-per-size", formula: "value / workTime", jobs: [{ id: "a", score: 1 }] }),
  full(
    "the input of contextPlan",
    contextPlanInputSchema,
    ...(["cycle", "event"] as const).map((compaction) => ({
      calls: 3,
      weights: tokenWeights,
      live: terms,
      cacheLifeMinutes: 5,
      session: { context: 10, idleMinutes: 1 },
      clear: { fixed: 1, job: 2, cached: 0.5, callRatio: 1 },
      fresh: { context: 1, cached: 0.5, terms, callRatio: 1 },
      fork: { parent: 1, job: 2, terms, callRatio: 1, keepWarm: 0.5 },
      compaction,
    })),
  ),
  full("the output of contextPlan", contextPlanOutputSchema, ...(["continue", "resume"] as const).map((warm) => ({ choice: warm, warm, costs: [{ policy: warm, cost: 1, ratio: 1 }], margin: 0 }))),
  full("the input of affinity", affinityInputSchema, {
    candidates: [{ id: "j1", band: 0, calls: 3, files: ["f"] }, { id: "j2", band: "urgent", calls: 3, files: ["f"] }],
    session: { context: 10, files: ["f"] },
    weights: tokenWeights,
    spread: 0.5,
    window: 3,
  }),
  full("the output of affinity", affinityOutputSchema, [{ id: "j1", place: 1, share: 0.5, needed: 1, gain: 2, moved: true }]),
  full("the input of parents", parentsInputSchema, { jobs: [{ id: "j1", calls: 3, files: ["f"] }], weights: tokenWeights, spread: 0.5, tokens: { f: 10 }, fileTokens: 20, minShared: 1, budget: 90 }),
  full("the output of parents", parentsOutputSchema, (["parent", "over budget", "no gain"] as const).map((decision) => ({ jobs: ["j1"], files: ["f"], context: 1, gain: 2, decision }))),
  full("the input of topology", topologyInputSchema, {
    items: [{ id: "i1", size: "small", repository: "r", initiative: "n", deps: ["i0"] }],
    calls: { small: { family: "beta", a: 1, b: 2 }, large: 3 },
    policies: ["T3", pointOf(1), pointOf(2), pointOf(3)],
    units: { price: tokenWeights },
    context,
    coldCallLaws: { fresh: 1, clear: 2, fork: 3 },
    parents: { callsPerHour: 1, resultTokens: 2, keepWarmOutput: 3, cacheLifeMinutes: 5 },
    runner: { price: 1 },
    classes: { small: { weight: 1, escalation: 0.1, nextWeight: 2 } },
    speed: { pace: 1, startHours: 1, mergeWaitHours: 1, idleShare: 0.1 },
    wip: 2,
    limits: {
      pool: { week: 1, workerHour: 1, accounts: [{ window: 1, share: 0.5 }] },
      ci: { day: 1, fixed: 1, scaled: 1, workers: 1, pairShare: 0.5 },
      starts: { cap: 1, base: 1, perSession: 1 },
      memory: { live: 1, free: 1, floor: 1, perSession: 1 },
      nonWorkers: 1,
    },
    headless: { memory: 1, startsPerMinute: 1 },
    coordination: { law: { base: 1, perSharing: 1, overlap: 1 }, load: { prsPerHour: 1, openHours: 1 }, prsPerItem: 1, runs: { firstRuns: 1, runMinutes: 1, dollarsPerMinute: 1 } },
    newShare: 0.5,
    runs: 2,
    seed: 1,
  }),
  full("the output of topology", topologyOutputSchema, {
    rows: [
      {
        policy: "T3",
        point: pointOf(1),
        cost: { price: { total: band, parts: { read: 1, write: 1, start: 1, compaction: 1, output: 1, parent: 1, runner: 1, total: 7 } } },
        workers: { count: 1, first: "demand", limits: { demand: 1, pool: 2, ci: 3, starts: 4, memory: 5 } },
        finishHours: band,
        sessions: 1,
        memory: 1,
        starts: 1,
        fits: true,
        coordination: { mergeUps: 1, ciDollars: 1 },
      },
    ],
    record: { schema: "scheduler-topology/1", input: "h1", output: "h2", seed: 1, seeds: [1, 2] },
  }),
  full("the input of contextChoice", contextChoiceInputSchema, { calls: 3, context, weights: tokenWeights, options: { gapMinutes: 1, cacheLifeMinutes: 5, resumeContext: 10, keepWarm: 0.5, policies: ["fork"] } }),
  full("the output of contextChoice", contextChoiceOutputSchema, ...(["continue", "resume"] as const).map((live) => ({ live, costs: { continue: 1, fork: 2 }, choice: "fork" as const }))),
  full("the input of pace", paceInputSchema, {
    window: { start: 0, end: 10 },
    now: 5,
    readings: [{ at: 1, used: 2, units: 3 }],
    units: 2,
    rule: { start: 1, min: 1, max: 4, stopAt: 95, band: 5, measureHours: 6 },
  }),
  full("the output of pace", paceOutputSchema, ...(["stop", "measure", "band"] as const).map((basis) => ({ count: 1, basis, used: 1, gone: 1, lead: 0, perUnitHour: 1, forecast: 90 }))),
  full("the input of pool", poolInputSchema, { accounts: poolAccounts, now: 5, budget: 100, pace: 10, horizonMs: 50, weekMs: 60_000, slackMs: 1 }),
  full(
    "the output of pool",
    poolOutputSchema,
    ...(["empty", "lasts", "no-pace", "no-reading"] as const).map((forecast) => ({
      accounts: (["read", "reset", "unknown"] as const).map((state) => ({ account: state, state, left: 1, resetsAt: 9, readAt: 1 })),
      known: 2,
      unknown: 1,
      left: 200,
      capacity: 300,
      pace: 10,
      paceShare: 0.2,
      forecast,
      emptyAt: 7,
      horizonEnd: 55,
    })),
  ),
  full("the input of poolAccounts", poolAccountsInputSchema, { readings: [{ at: 1, percent: 2, resetsAt: 9 }], now: 5, lastUse: 4, keepMs: 100, weekMs: 60_000 }),
  full("the output of poolAccounts", poolAccountsOutputSchema, { accounts: poolAccounts }),
  full("the input of planValue", planValueInputSchema, { shipped: [{ at: 1, value: 2 }], start: 0, days: 2 }),
  full("the input of slope", slopeInputSchema, { series: [0, 2, 2], window: 2 }),
  full("the output of slope", slopeOutputSchema, { slope: [0, 2, 1] }),
  full("the output of planValue", planValueOutputSchema, { value: [0, 2, 2], velocity: [2, 0], acceleration: [-2] }),
  full("the input of levelCheck", levelTreeSchema, levelTree),
  full("the output of levelCheck", levelCheckOutputSchema, { problems: ["a problem"] }),
  full("the input of levelReorg", levelReorgInputSchema, { tree: levelTree, ask: { box: "host", share: "s", amount: 2 } }),
  full("the output of levelReorg", levelReorgOutputSchema, { granted: true, short: 0, steps: [{ box: "host", share: "s", from: 4, to: 6 }], tree: levelTree }),
  full("the input of multiqueue", multiqueueInputSchema, { ...multiqueue, overdue: tiers }, { ...multiqueue, overdue: { afterMs: 5, maxPriority: 1 } }),
  full("the output of multiqueue", multiqueueOutputSchema, { picks: (["urgent", "overdue", "share"] as const).map((tier) => ({ candidate: flatCandidate, target: 1, load: 0, aging: 0.5, tier })) }),
  full("the input of worth", worthInputSchema, {
    items: [{ ref: "i1", value: 1, valueOnce: 2, hours: 3, groups: [{ id: "g", share: 0.5 }], speeds: [{ to: "g", factor: 2 }] }],
    horizonDays: 20,
    options: { damping: 0.5, maxSteps: 9, tolerance: 0.001 },
    detail: { ref: "i1", maxEdges: 2, limit: 3 },
  }),
  full("the output of worth", worthOutputSchema, {
    horizonDays: 20,
    damping: 0.5,
    items: [{ ref: "i1", direct: 1, gain: 2, worth: 3, hours: 3, perHour: 1, edges: (["item", "group", "none"] as const).map((kind) => ({ to: "g", factor: 2, kind, targets: 1, savedHours: 1, direct: 1, through: 1 })) }],
    steps: 2,
    converged: true,
    capped: 0,
    detail: { ref: "i1", paths: [{ refs: ["i1", "g"], worth: 1 }], edgesIn: [{ from: "i2", to: "i1", factor: 2, worth: 1 }] },
  }),
  full("the input of load", loadInputSchema, { ...anyLoad, policy }),
  full("the output of load", loadOutputSchema, {
    jobs: [{ job: oneJob, kind: "k", durationMs: 5, use: 2, start: 1, end: 6, refused: false }],
    samples: [{ at: 0, waiting: 1, running: 1, used: 2, held: 4, capacity: 8 }],
    score: loadScore,
  }),
  full("the input of loadCompare", loadCompareInputSchema, { ...anyLoad, policies: [{ label: "one", policy, reservation: { afterMs: 1 } }] }),
  full("the output of loadCompare", loadCompareOutputSchema, { rows: [{ label: "one", score: loadScore }] }),
  full("the input of simulate", simulateInputSchema, { ...simulationRun, policy }, { ...simulationRun, workers: 2, policy }),
  full("the output of simulate", simulateOutputSchema, simulation),
  full("the input of simulateCompare", simulateCompareInputSchema, { ...simulationRun, policies: [{ label: "one", policy }] }),
  full("the output of simulateCompare", simulateCompareOutputSchema, { rows: [{ label: "one", simulation, difference: interval }] }),
  full("the input of simulateSpeedups", simulateSpeedupsInputSchema, { ...simulationRun, policy, variants: [{ label: "one", speedups: simulationRun.speedups ?? [] }] }),
  full("the output of simulateSpeedups", simulateSpeedupsOutputSchema, { base: simulation, rows: [{ label: "one", volume: interval, difference: interval, equalRuns: 3 }] }),
  full("the input of simulateReplay", simulateReplayInputSchema, { record: simulation.record, input: { ...simulationRun, policy } }),
  full("the output of simulateReplay", simulateReplayOutputSchema, { same: false, record: simulation.record, problems: ["volume"] }),
  full("the input of sizeFit", sizeFitInputSchema, { records: [{ size: "S", days: 1 }] }),
  full("the output of sizeFit", sizeFitOutputSchema, { laws: { S: { median: 1, spread: 0.5, n: 4 } }, skipped: [{ size: "L", reason: "a reason" }] }),
];
