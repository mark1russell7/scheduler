/**
 * The schemas of the inputs and the outputs of the procedures. Each schema has the type of the engine. Thus a field of the
 * engine with a different type, or a new necessary field, is an error of the compiler.
 *
 * A record keeps a field that its schema does not know, as the plain functions do. A call refuses such a field at the top level.
 */
import type {
  ComparedPick,
  ComparedPlan,
  Explanation,
  ForwardInput,
  ForwardRun,
  Job,
  JobPick,
  JobTimes,
  PassReason,
  PickLevel,
  PickRecord,
  Placement,
  PlacementInput,
  Plan,
  PlanComparison,
  PlanInput,
  PlannedPick,
  PlanSlot,
  PlanState,
  ParsedScenarioPolicy,
  PolicyRow,
  PolicySpec,
  Queue,
  QueueTree,
  ReservationRule,
  Resource,
  SchedulerEvent,
  SchedulerState,
  ScenarioPolicy,
  RecordedTick,
  TickResult,
  TimedPlan,
} from "@mark1russell7/scheduler";
import { SCENARIO_POLICIES } from "@mark1russell7/scheduler";
import { LIMIT_NAMES, TOPOLOGY_AXES, TOPOLOGY_SCHEMA } from "@mark1russell7/scheduler/topology";
import type {
  ContextChoice,
  ContextChoiceOptions,
  ContextTerms,
  CostParts,
  GrowthTerms,
  LimitTerms,
  TokenWeights,
  TopologyInput,
  TopologyPoint,
  TopologySimulation,
} from "@mark1russell7/scheduler/topology";
import * as z from "zod";

/** The input of `scheduler.tick`. */
export interface TickInput {
  readonly state: SchedulerState;
  readonly policy: PolicySpec;
  /** The time of the tick, in milliseconds. */
  readonly now: number;
}

/** The input of `scheduler.replay`. */
export interface ReplayInput {
  /** The state before the first event. */
  readonly state: SchedulerState;
  readonly policy: PolicySpec;
  /** The events, in their order. */
  readonly events: readonly SchedulerEvent[];
}

/** The input of `scheduler.compare`. */
export interface CompareInput {
  /** The base plan: the value of `scheduler.plan`, or rows with the same ranked times. */
  readonly base: ComparedPlan;
  /** The plan to compare with the base plan, for example the plan of another policy. */
  readonly other: ComparedPlan;
}

/** The input of `scheduler.state`. */
export interface StateInput {
  /** The plan: the value of `scheduler.plan`, or rows with the same times. */
  readonly plan: TimedPlan;
  /** The time of the state, in milliseconds. */
  readonly at: number;
}

/** The input of `scheduler.table`: the input of a forward run, with a list of policies in place of one policy. */
export interface TableInput extends Omit<ForwardInput, "policy"> {
  /** The policies of the rows, in the order of the rows. */
  readonly policies: readonly PolicySpec[];
}

/** The input of `scheduler.explain`. */
export interface ExplainInput {
  readonly state: SchedulerState;
  /** The time of the query, in milliseconds. */
  readonly now: number;
  /** The policy. With a policy, the query gives the starts of a tick, and the reason `policy`. */
  readonly policy?: PolicySpec | undefined;
}

const amounts = z.record(z.string(), z.number());
const param = z.union([z.number(), z.tuple([z.number(), z.number()])]);
const policyParams = z.record(z.string(), z.union([z.number(), z.string(), z.boolean()]));

const law: z.ZodType<Exclude<Job["size"], number>> = z.lazy(() =>
  z.discriminatedUnion("family", [
    z.looseObject({ family: z.literal("lognormal"), mu: param, sigma: param }),
    z.looseObject({ family: z.literal("pareto"), scale: param, shape: param }),
    z.looseObject({ family: z.literal("zipf"), n: z.number(), exponent: param }),
    z.looseObject({ family: z.literal("beta"), a: param, b: param }),
    z.looseObject({ family: z.literal("mixture"), parts: z.array(z.looseObject({ weight: z.number(), part: law })) }),
    z.looseObject({ family: z.literal("recorded"), values: z.array(z.number()) }),
  ]),
);

const queue: z.ZodType<Queue> = z.looseObject({
  id: z.string(),
  share: z.number().describe("The weight of the queue, above 0"),
  get queues() {
    return z.array(queue).optional();
  },
  spill: z.string().nullable().optional(),
  first: z.boolean().optional().describe("With true, the queue goes before the other queues of its level"),
});

/** The schema of the size of a job: one number or a law. */
export const jobSizeSchema: z.ZodType<Job["size"]> = z.union([z.number(), law]);

const job: z.ZodType<Job> = z.looseObject({
  id: z.string(),
  queue: z.string().describe("The id of a queue that holds jobs"),
  size: jobSizeSchema.describe("The size of the work: one number or a law of sizes"),
  needs: amounts.describe("The amount of each resource that the job holds"),
  deps: z.array(z.string()).describe("The ids of the jobs that must end first"),
  priority: z.number().describe("The priority. The value 0 comes first"),
  affinity: z.string().nullable(),
  since: z.number().describe("The time, in milliseconds, from which the job waits"),
  deadline: z.number().optional(),
  score: z.number().optional().describe("The score of the policy score-order. A higher score comes first"),
  parent: z.string().optional(),
  claim: amounts.optional(),
  group: z.string().optional(),
  reserve: amounts.optional().describe("The room above the capacity that the job can use, for example for a forced start"),
  loanMs: z.number().optional().describe("The longest time for which the job can run on borrowed room, in milliseconds. With no value, the job does not borrow"),
});

/** The schema of a job. */
export const jobSchema: z.ZodType<Job> = job;

/** The schema of the rule of the reservation for a large job. */
export const reservationSchema: z.ZodType<ReservationRule> = z.looseObject({ afterMs: z.number() });

/** The schema of a resource. */
export const resourceSchema: z.ZodType<Resource> = z.looseObject({ id: z.string(), capacity: z.number() });

/** The schema of the tree of the queues. */
export const treeSchema: z.ZodType<QueueTree> = z.looseObject({ queues: z.array(queue), spill: z.string().nullable(), last: z.string().nullable().optional() });

/** The schema of a state. It checks the shape only: `stateProblems` of the engine gives the problems of the content. */
export const stateSchema: z.ZodType<SchedulerState> = z.looseObject({
  resources: z.array(resourceSchema),
  tree: treeSchema,
  waiting: z.array(job),
  running: z.array(
    z.looseObject({
      job,
      start: z.number(),
      loan: z.looseObject({ amounts, until: z.number() }).optional().describe("The amounts that the job borrows, and the time at which the loan ends"),
    }),
  ),
  ended: z.array(z.looseObject({ id: z.string(), queue: z.string(), start: z.number(), end: z.number(), done: z.boolean() })),
  warm: z.array(z.string()),
  seed: z.number(),
  ticks: z.number(),
  reservation: reservationSchema.optional(),
  lendable: amounts.optional().describe("The room that the running jobs hold and do not use, for each resource"),
});

/** The schema of a policy: its kind and the values of its params. */
export const policySchema: z.ZodType<PolicySpec> = z.looseObject({
  kind: z.string().describe("The kind of the policy, for example multiqueue"),
  params: policyParams.optional(),
});

/** The schema of the event that removes the old ended records. */
export const pruneEventSchema: z.ZodObject<{ type: z.ZodLiteral<"prune">; at: z.ZodNumber; before: z.ZodNumber; keep: z.ZodOptional<z.ZodArray<z.ZodString>> }, z.core.$loose> = z.looseObject({
  type: z.literal("prune"),
  at: z.number(),
  before: z.number(),
  keep: z.array(z.string()).optional(),
});

/** The schema of one event of a replay. */
export const eventSchema: z.ZodType<SchedulerEvent> = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("submit"), at: z.number(), job }),
  z.looseObject({ type: z.literal("end"), at: z.number(), job: z.string() }),
  z.looseObject({ type: z.literal("requeue"), at: z.number(), job: z.string() }),
  z.looseObject({ type: z.literal("cancel"), at: z.number(), job: z.string() }),
  z.looseObject({ type: z.literal("capacity"), at: z.number(), resource: z.string(), capacity: z.number() }),
  z.looseObject({ type: z.literal("lendable"), at: z.number(), amounts }),
  z.looseObject({ type: z.literal("warm"), at: z.number(), keys: z.array(z.string()) }),
  pruneEventSchema,
  z.looseObject({ type: z.literal("tick"), at: z.number() }),
]);

/** The schema of the input of `scheduler.tick`. */
export const tickInputSchema: z.ZodType<TickInput> = z.strictObject({
  state: stateSchema,
  policy: policySchema,
  now: z.number().describe("The time of the tick, in milliseconds"),
});

/** The schema of the input of `scheduler.replay`. */
export const replayInputSchema: z.ZodType<ReplayInput> = z.strictObject({
  state: stateSchema.describe("The state before the first event"),
  policy: policySchema,
  events: z.array(eventSchema).describe("The events, in their order"),
});

/** The schema of the input of `scheduler.explain`. */
export const explainInputSchema: z.ZodType<ExplainInput> = z.strictObject({
  state: stateSchema,
  now: z.number().describe("The time of the query, in milliseconds"),
  policy: policySchema.optional().describe("With a policy, the query gives the starts of a tick"),
});

/** The fields of the input of a forward run, less the policy. */
const runShape = {
  state: stateSchema,
  start: z.number().describe("The time of the first tick, in milliseconds"),
  horizonMs: z.number().describe("The length of the run, in milliseconds"),
  unitMs: z.number().optional().describe("The milliseconds of one unit of size. The default is 1"),
  durations: z
    .discriminatedUnion("kind", [z.looseObject({ kind: z.literal("quantile"), p: z.number() }), z.looseObject({ kind: z.literal("draw"), seed: z.number() })])
    .optional()
    .describe("The rule of the durations. The default is the median of each size"),
  lanes: z.looseObject({ resource: z.string(), lanes: z.array(z.looseObject({ id: z.string(), warm: z.string().nullable().optional() })) }).optional(),
  ends: amounts.optional().describe("The planned end of each job that runs at the start. A job with nested jobs does not end before its last nested job"),
  outside: amounts.optional().describe("The planned end of each dependency outside the state"),
};

/** The fields of the input of a forward run. */
const forwardShape = { ...runShape, policy: policySchema };

/** The schema of the input of `scheduler.table`: the fields of a forward run, with a list of policies in place of one policy. */
export const tableInputSchema: z.ZodType<TableInput> = z.strictObject({
  ...runShape,
  policies: z.array(policySchema).min(1).describe("The policies of the rows, in the order of the rows"),
});

/** The schema of the input of `scheduler.forward`. */
export const forwardInputSchema: z.ZodType<ForwardInput> = z.strictObject(forwardShape);

/** The schema of the input of `scheduler.plan`: the input of a forward run, with an optional horizon. */
export const planInputSchema: z.ZodType<PlanInput> = z.strictObject({
  ...forwardShape,
  horizonMs: z.number().optional().describe("The length of the plan, in milliseconds. The default is one hour"),
});

const level: z.ZodType<PickLevel> = z.looseObject({ queue: z.string(), target: z.number(), load: z.number(), aging: z.number(), tier: z.enum(["urgent", "overdue"]).optional() });

const borrowed = amounts.optional().describe("The amounts that the job borrowed. A start with no loan does not have the field");

const pick: z.ZodType<JobPick> = z.looseObject({ tick: z.number(), at: z.number(), job: z.string(), queue: z.string(), levels: z.array(level), loan: borrowed });

const loanEnds = z
  .array(z.looseObject({ tick: z.number(), at: z.number(), job: z.string(), queue: z.string(), end: z.enum(["returned", "expired", "early"]), afterPicks: z.number() }))
  .optional()
  .describe("The loans that ended. After the end returned the job runs on. After the ends expired and early the job waits again");

/** The fields of the output of a tick. */
const tickFields = { picks: z.array(pick), state: stateSchema, loanEnds };

/** The schema of the output of `scheduler.tick` and `scheduler.replay`. */
export const tickOutputSchema: z.ZodType<TickResult> = z.looseObject(tickFields);

/** The reasons that a pick can pass a job. They are also reasons of the explain query. */
const passReasons = [
  z.looseObject({ kind: z.literal("capacity"), resource: z.string(), claim: z.number(), capacity: z.number() }),
  z.looseObject({ kind: z.literal("room"), resource: z.string(), amount: z.number(), free: z.number() }),
  z.looseObject({ kind: z.literal("safe-order") }),
  z.looseObject({ kind: z.literal("reservation"), job: z.string() }),
  z.looseObject({ kind: z.literal("loan"), job: z.string() }),
  z.looseObject({ kind: z.literal("group"), group: z.string(), jobs: z.array(z.string()) }),
  z.looseObject({ kind: z.literal("policy") }),
] as const;

const reason: z.ZodType<Explanation["waits"][number]["reasons"][number]> = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("dependency"), job: z.string() }),
  z.looseObject({ kind: z.literal("parent"), job: z.string() }),
  ...passReasons,
]);

const passReason: z.ZodType<PassReason> = z.discriminatedUnion("kind", [...passReasons]);

/** The schema of the output of `scheduler.explain`. */
export const explainOutputSchema: z.ZodType<Explanation> = z.looseObject({
  now: z.number(),
  waits: z.array(z.looseObject({ job: z.string(), reasons: z.array(reason) })),
  starts: z.array(z.string()),
  reservation: z.string().nullable(),
  order: z.array(z.string()),
  unsafe: z.array(z.string()),
  edges: z.array(z.looseObject({ from: z.string(), to: z.string(), kind: z.enum(["dependency", "parent", "nested", "room", "reservation", "group"]) })),
  cycles: z.array(z.array(z.string())),
  stuck: z.array(z.string()),
});

const unplanned = z.looseObject({
  job: z.string(),
  reason: z.discriminatedUnion("kind", [
    z.looseObject({ kind: z.literal("outside"), jobs: z.array(z.string()) }),
    z.looseObject({ kind: z.literal("late"), jobs: z.array(z.string()) }),
    z.looseObject({ kind: z.literal("parent"), jobs: z.array(z.string()) }),
    z.looseObject({ kind: z.literal("horizon") }),
  ]),
});

/** The schema of the output of `scheduler.forward`. */
export const forwardOutputSchema: z.ZodType<ForwardRun> = z.looseObject({
  picks: z.array(
    z.looseObject({ rank: z.number(), job: z.string(), queue: z.string(), lane: z.string().nullable(), start: z.number(), end: z.number(), levels: z.array(level), loan: borrowed }),
  ),
  stopped: z
    .array(z.looseObject({ job: z.string(), queue: z.string(), lane: z.string().nullable(), start: z.number(), end: z.number() }))
    .optional()
    .describe("The runs that stopped at the end of their loans"),
  loanEnds,
  ends: amounts,
  unplanned: z.array(unplanned),
  horizonEnd: z.number(),
  state: stateSchema,
});

const recordFields = {
  tick: z.number(),
  at: z.number(),
  job: z.string(),
  queue: z.string(),
  worker: z.string().nullable(),
  rule: z.looseObject({ policy: z.string(), params: policyParams, levels: z.array(level), chosen: z.string(), choices: z.number() }),
  loan: borrowed,
  passed: z.array(z.looseObject({ job: z.string(), queue: z.string(), since: z.number(), reasons: z.array(passReason) })),
};

const pickRecord: z.ZodType<PickRecord> = z.looseObject(recordFields);

/** The schema of the output of `scheduler.picks`: the output of `scheduler.tick` with the record of each pick. */
export const picksOutputSchema: z.ZodType<RecordedTick> = z.looseObject({ ...tickFields, records: z.array(pickRecord) });

const plannedPick: z.ZodType<PlannedPick> = z.looseObject({ ...recordFields, rank: z.number(), since: z.number(), end: z.number() });

const jobTimes: z.ZodType<JobTimes> = z.looseObject({ job: z.string(), queue: z.string(), worker: z.string().nullable(), since: z.number(), at: z.number(), end: z.number() });

/** The schema of a plan: the output of `scheduler.plan`. */
export const planSchema: z.ZodType<Plan> = z.looseObject({
  start: z.number(),
  horizonEnd: z.number(),
  running: z.array(jobTimes),
  picks: z.array(plannedPick),
  unplanned: z.array(unplanned),
});

/** The schema of the input of `scheduler.state`. It reads only the times of the plan. */
export const stateInputSchema: z.ZodType<StateInput> = z.strictObject({
  plan: z
    .looseObject({ start: z.number(), running: z.array(jobTimes).optional(), picks: z.array(jobTimes), unplanned: z.array(z.looseObject({ job: z.string() })) })
    .describe("The plan, for example the value of scheduler.plan"),
  at: z.number().describe("The time of the state, in milliseconds"),
});

const jobPlace = z.enum(["backlog", "queue", "worker", "done"]);

/** The schema of the output of `scheduler.state`. */
export const stateOutputSchema: z.ZodType<PlanState> = z.looseObject({
  at: z.number(),
  jobs: z.array(z.looseObject({ job: z.string(), place: jobPlace, queue: z.string().nullable(), worker: z.string().nullable() })),
  counts: z.record(jobPlace, z.number()),
});

/** The schema of the input of `scheduler.place`. */
export const placeInputSchema: z.ZodType<PlacementInput> = z.strictObject({
  job: z
    .looseObject({
      home: z.string().describe("The id of the machine that holds the files of the job"),
      needs: amounts.describe("The amount of each resource that the job takes"),
      zone: z.string().optional().describe("The zone that the files of the job cannot leave"),
    })
    .describe("The job"),
  machines: z
    .array(
      z.looseObject({
        id: z.string(),
        zone: z.string().optional(),
        capacity: amounts.describe("The full amount of each resource"),
        free: amounts.describe("The free amount of each resource"),
        roomMs: z.number().nullable().describe("The expected time until the machine has the room, in milliseconds, or null when nobody knows it"),
        copyMs: z.number().describe("The time to copy the files of the job to the machine, in milliseconds"),
      }),
    )
    .describe("The machines of the pool, with the home of the job"),
});

/** The schema of the output of `scheduler.place`. */
export const placeOutputSchema: z.ZodType<Placement> = z.looseObject({
  machine: z.string().nullable(),
  cause: z.enum(["home-room", "home-wait", "earlier", "none"]),
  readyMs: z.number().nullable(),
  options: z.array(z.looseObject({ machine: z.string(), fit: z.enum(["room", "wait", "unknown", "zone", "small"]), readyMs: z.number().nullable() })),
});

const comparedPick: z.ZodType<ComparedPick> = z.looseObject({ job: z.string(), rank: z.number(), worker: z.string().nullable(), at: z.number(), end: z.number() });

const comparedPlan: z.ZodType<ComparedPlan> = z.looseObject({ picks: z.array(comparedPick) });

/** The schema of the input of `scheduler.compare`. It reads only the ranked times of each pick. */
export const compareInputSchema: z.ZodType<CompareInput> = z.strictObject({
  base: comparedPlan.describe("The base plan, for example the value of scheduler.plan"),
  other: comparedPlan.describe("The plan to compare with the base plan"),
});

const slot: z.ZodType<PlanSlot> = z.looseObject({ rank: z.number(), worker: z.string().nullable(), start: z.number(), end: z.number() });
const changeKind = z.enum(["same", "earlier", "later", "worker", "end", "order", "added", "dropped"]);

/** The schema of the output of `scheduler.compare`. */
export const compareOutputSchema: z.ZodType<PlanComparison> = z.looseObject({
  changes: z.array(z.looseObject({ job: z.string(), kind: changeKind, base: slot.nullable(), other: slot.nullable(), shiftMs: z.number().nullable(), rankShift: z.number().nullable() })),
  counts: z.record(changeKind, z.number()),
});

const waitSummary = z.looseObject({ count: z.number(), mean: z.number(), p50: z.number(), p95: z.number(), max: z.number() });

/** The schema of the output of `scheduler.table`: one row for each policy, in the order of the input. */
export const tableOutputSchema: z.ZodType<PolicyRow[]> = z.array(
  z.looseObject({
    policy: policySchema,
    started: z.number(),
    unplanned: z.number(),
    waits: waitSummary.nullable(),
    spanMs: z.number(),
    use: amounts,
  }),
);

/** The input of `scheduler.scenarioPolicy`: the policy block of a scenario document, as the document has it. */
export interface ScenarioPolicyInput {
  readonly policy?: unknown;
}

/** The schema of the input of `scheduler.scenarioPolicy`. The block can have any form: the parse gives its problems. */
export const scenarioPolicyInputSchema: z.ZodType<ScenarioPolicyInput> = z.strictObject({
  policy: z.unknown().optional().describe("The policy block of a scenario: an object with an id and optional params"),
});

const scenarioPolicyId = z.enum(SCENARIO_POLICIES);

/** The schema of the policy of a scenario, with each param. */
export const scenarioPolicySchema: z.ZodType<ScenarioPolicy> = z.looseObject({ id: scenarioPolicyId, params: policyParams });

/** The schema of the output of `scheduler.scenarioPolicy`. */
export const scenarioPolicyOutputSchema: z.ZodType<ParsedScenarioPolicy> = z.looseObject({
  policy: scenarioPolicySchema.nullable(),
  id: scenarioPolicyId.nullable(),
  problems: z.array(z.string()),
});

const weightsSchema: z.ZodType<TokenWeights> = z.looseObject({
  read: z.number().describe("The weight of one token that a call reads from the cache"),
  write: z.number().describe("The weight of one token that a call writes to the cache"),
  output: z.number().describe("The weight of one output token"),
});

const head = z.looseObject({ calls: z.number(), growth: z.number() });
const growthSchema: z.ZodType<GrowthTerms> = z.looseObject({ growth: z.number(), output: z.number(), head: head.optional() });

const contextSchema: z.ZodType<ContextTerms> = z.looseObject({
  cap: z.looseObject({ cap: z.number(), post: z.number(), expiry: z.number().optional(), summary: z.number().optional() }).describe("The context at which a session compacts, and the context after it"),
  live: growthSchema.describe("The growth and the output of each call of a live session"),
  worker: z.looseObject({ start: z.number(), cached: z.number(), growth: z.number(), output: z.number(), head: head.optional() }).describe("The start, the cached share, the growth and the output of a fresh worker"),
  clear: z.looseObject({ fixed: z.number(), item: z.number() }).describe("The cached prefix and the item part of a clear"),
  fork: z.looseObject({ parent: z.number(), item: z.number(), growth: growthSchema.optional() }).describe("The parent context and the item part of a fork"),
  coldCalls: z.looseObject({ fresh: z.number().optional(), clear: z.number().optional(), fork: z.number().optional() }).optional(),
});

const sizeLaw = z.union([z.number(), law]);

const pointSchema: z.ZodType<TopologyPoint> = z.looseObject({
  sessionKey: z.enum(TOPOLOGY_AXES.sessionKey),
  sessionsPerKey: z.enum(TOPOLOGY_AXES.sessionsPerKey),
  sessionLife: z.enum(TOPOLOGY_AXES.sessionLife),
  contextPolicy: z.enum(TOPOLOGY_AXES.contextPolicy),
  workerKind: z.enum(TOPOLOGY_AXES.workerKind),
  wipPerSession: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  classes: z.enum(TOPOLOGY_AXES.classes),
  pick: z.enum(TOPOLOGY_AXES.pick),
});

const limitsSchema: z.ZodType<LimitTerms> = z.looseObject({
  pool: z.looseObject({ week: z.number(), workerHour: z.number(), accounts: z.array(z.looseObject({ window: z.number(), share: z.number() })).optional() }).optional(),
  ci: z.looseObject({ day: z.number(), fixed: z.number(), scaled: z.number(), workers: z.number(), pairShare: z.number() }).optional(),
  starts: z.looseObject({ cap: z.number(), base: z.number(), perSession: z.number() }).optional(),
  memory: z.looseObject({ live: z.number(), free: z.number(), floor: z.number(), perSession: z.number() }).optional(),
  nonWorkers: z.number().describe("The count of the sessions that are not workers"),
});

/** The schema of the input of `scheduler.topology`. It checks the shape only: `topologyInputProblems` of the engine gives the problems of the content. */
export const topologyInputSchema: z.ZodType<TopologyInput> = z.strictObject({
  items: z
    .array(z.looseObject({ id: z.string(), size: z.string(), repository: z.string().optional(), initiative: z.string().optional(), deps: z.array(z.string()).optional() }))
    .describe("The items of the set, each with its size class, repository, initiative and dependencies"),
  calls: z.record(z.string(), sizeLaw).describe("The law of the calls of an item in a live session, for each size class"),
  policies: z.array(z.union([z.string(), pointSchema])).min(1).describe("The topologies: the id of a preset, for example T3, or a point of the space"),
  units: z.record(z.string(), weightsSchema).describe("The weights of each unit of cost, by the name of the unit"),
  context: contextSchema,
  coldCallLaws: z.looseObject({ fresh: sizeLaw.optional(), clear: sizeLaw.optional(), fork: sizeLaw.optional() }).optional(),
  parents: z.looseObject({ callsPerHour: z.number(), resultTokens: z.number().optional(), keepWarmOutput: z.number().optional(), cacheLifeMinutes: z.number().optional() }).optional(),
  runner: amounts.optional().describe("The cost of the runner of a headless worker for each item, by unit"),
  classes: z.record(z.string(), z.looseObject({ weight: z.number(), escalation: z.number(), nextWeight: z.number() })).optional(),
  speed: z.looseObject({ pace: sizeLaw, startHours: z.number().optional(), mergeWaitHours: z.number().optional(), idleShare: z.number().optional() }),
  wip: z.number().describe("The items that a topology wants in progress"),
  limits: limitsSchema,
  headless: z.looseObject({ memory: z.number(), startsPerMinute: z.number() }).optional(),
  coordination: z
    .looseObject({
      law: z.looseObject({ base: z.number(), perSharing: z.number(), overlap: z.number() }),
      load: z.looseObject({ prsPerHour: z.number(), openHours: z.number() }),
      prsPerItem: z.number(),
      runs: z.looseObject({ firstRuns: z.number(), runMinutes: z.number(), dollarsPerMinute: z.number() }),
    })
    .optional(),
  newShare: z.number().optional(),
  runs: z.number().describe("The count of the runs"),
  seed: z.number().describe("The seed of the simulation"),
});

const band = z.looseObject({ p10: z.number(), p50: z.number(), p90: z.number() });
const costPartsSchema: z.ZodType<CostParts> = z.looseObject({
  read: z.number(),
  write: z.number(),
  start: z.number(),
  compaction: z.number(),
  output: z.number(),
  parent: z.number(),
  runner: z.number(),
  total: z.number(),
});
const limitName = z.enum(LIMIT_NAMES);

/** The schema of the output of `scheduler.topology`. */
export const topologyOutputSchema: z.ZodType<TopologySimulation> = z.looseObject({
  rows: z.array(
    z.looseObject({
      policy: z.string(),
      point: pointSchema,
      cost: z.record(z.string(), z.looseObject({ total: band, parts: costPartsSchema })),
      workers: z.looseObject({ count: z.number(), first: limitName, limits: z.record(limitName, z.number().nullable()) }),
      finishHours: band.nullable(),
      sessions: z.number(),
      memory: z.number().nullable(),
      starts: z.number().nullable(),
      fits: z.boolean().nullable(),
      coordination: z.looseObject({ mergeUps: z.number(), ciDollars: z.number() }).nullable(),
    }),
  ),
  record: z.looseObject({ schema: z.literal(TOPOLOGY_SCHEMA), input: z.string(), output: z.string(), seed: z.number(), seeds: z.array(z.number()) }),
});

/** The input of `scheduler.contextChoice`: one item and the terms of the context policies. */
export interface ContextChoiceInput {
  /** The calls of the item in a live session. */
  readonly calls: number;
  readonly context: ContextTerms;
  readonly weights: TokenWeights;
  readonly options?: ContextChoiceOptions | undefined;
}

const contextPolicy = z.enum(TOPOLOGY_AXES.contextPolicy);

/** The schema of the input of `scheduler.contextChoice`. */
export const contextChoiceInputSchema: z.ZodType<ContextChoiceInput> = z.strictObject({
  calls: z.number().describe("The calls of the item in a live session"),
  context: contextSchema,
  weights: weightsSchema.describe("The weights of the unit of cost"),
  options: z
    .looseObject({
      gapMinutes: z.number().optional(),
      cacheLifeMinutes: z.number().optional(),
      resumeContext: z.number().optional(),
      keepWarm: z.number().optional(),
      policies: z.array(contextPolicy).optional(),
    })
    .optional()
    .describe("The wait since the last call, the cache life, the keep-warm share of a fork and the policies that the choice can take"),
});

/** The schema of the output of `scheduler.contextChoice`. */
export const contextChoiceOutputSchema: z.ZodType<ContextChoice> = z.looseObject({
  live: z.enum(["continue", "resume"]),
  costs: z.partialRecord(contextPolicy, z.number()),
  choice: contextPolicy,
});
