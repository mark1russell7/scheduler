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
  ReservationRule,
  SchedulerEvent,
  SchedulerState,
  RecordedTick,
  TickResult,
  TimedPlan,
} from "@mark1russell7/scheduler";
import { SCENARIO_POLICIES } from "@mark1russell7/scheduler";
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
});

const job: z.ZodType<Job> = z.looseObject({
  id: z.string(),
  queue: z.string().describe("The id of a queue that holds jobs"),
  size: z.union([z.number(), law]).describe("The size of the work: one number or a law of sizes"),
  needs: amounts.describe("The amount of each resource that the job holds"),
  deps: z.array(z.string()).describe("The ids of the jobs that must end first"),
  priority: z.number().describe("The priority. The value 0 comes first"),
  affinity: z.string().nullable(),
  since: z.number().describe("The time, in milliseconds, from which the job waits"),
  deadline: z.number().optional(),
  parent: z.string().optional(),
  claim: amounts.optional(),
  group: z.string().optional(),
});

const reservation: z.ZodType<ReservationRule> = z.looseObject({ afterMs: z.number() });

/** The schema of a state. It checks the shape only: `stateProblems` of the engine gives the problems of the content. */
export const stateSchema: z.ZodType<SchedulerState> = z.looseObject({
  resources: z.array(z.looseObject({ id: z.string(), capacity: z.number() })),
  tree: z.looseObject({ queues: z.array(queue), spill: z.string().nullable() }),
  waiting: z.array(job),
  running: z.array(z.looseObject({ job, start: z.number() })),
  ended: z.array(z.looseObject({ id: z.string(), queue: z.string(), start: z.number(), end: z.number(), done: z.boolean() })),
  warm: z.array(z.string()),
  seed: z.number(),
  ticks: z.number(),
  reservation: reservation.optional(),
});

/** The schema of a policy: its kind and the values of its params. */
export const policySchema: z.ZodType<PolicySpec> = z.looseObject({
  kind: z.string().describe("The kind of the policy, for example multiqueue"),
  params: policyParams.optional(),
});

/** The schema of one event of a replay. */
export const eventSchema: z.ZodType<SchedulerEvent> = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("submit"), at: z.number(), job }),
  z.looseObject({ type: z.literal("end"), at: z.number(), job: z.string() }),
  z.looseObject({ type: z.literal("requeue"), at: z.number(), job: z.string() }),
  z.looseObject({ type: z.literal("capacity"), at: z.number(), resource: z.string(), capacity: z.number() }),
  z.looseObject({ type: z.literal("warm"), at: z.number(), keys: z.array(z.string()) }),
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
  ends: amounts.optional().describe("The planned end of each job that runs at the start"),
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

const level: z.ZodType<PickLevel> = z.looseObject({ queue: z.string(), target: z.number(), load: z.number(), aging: z.number() });

const pick: z.ZodType<JobPick> = z.looseObject({ tick: z.number(), at: z.number(), job: z.string(), queue: z.string(), levels: z.array(level) });

/** The schema of the output of `scheduler.tick` and `scheduler.replay`. */
export const tickOutputSchema: z.ZodType<TickResult> = z.looseObject({ picks: z.array(pick), state: stateSchema });

/** The reasons that a pick can pass a job. They are also reasons of the explain query. */
const passReasons = [
  z.looseObject({ kind: z.literal("capacity"), resource: z.string(), claim: z.number(), capacity: z.number() }),
  z.looseObject({ kind: z.literal("room"), resource: z.string(), amount: z.number(), free: z.number() }),
  z.looseObject({ kind: z.literal("safe-order") }),
  z.looseObject({ kind: z.literal("reservation"), job: z.string() }),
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
    z.looseObject({ kind: z.literal("horizon") }),
  ]),
});

/** The schema of the output of `scheduler.forward`. */
export const forwardOutputSchema: z.ZodType<ForwardRun> = z.looseObject({
  picks: z.array(
    z.looseObject({ rank: z.number(), job: z.string(), queue: z.string(), lane: z.string().nullable(), start: z.number(), end: z.number(), levels: z.array(level) }),
  ),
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
  passed: z.array(z.looseObject({ job: z.string(), queue: z.string(), since: z.number(), reasons: z.array(passReason) })),
};

const pickRecord: z.ZodType<PickRecord> = z.looseObject(recordFields);

/** The schema of the output of `scheduler.picks`: the output of `scheduler.tick` with the record of each pick. */
export const picksOutputSchema: z.ZodType<RecordedTick> = z.looseObject({ picks: z.array(pick), state: stateSchema, records: z.array(pickRecord) });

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

/** The schema of the output of `scheduler.scenarioPolicy`. */
export const scenarioPolicyOutputSchema: z.ZodType<ParsedScenarioPolicy> = z.looseObject({
  policy: z.looseObject({ id: scenarioPolicyId, params: policyParams }).nullable(),
  id: scenarioPolicyId.nullable(),
  problems: z.array(z.string()),
});
