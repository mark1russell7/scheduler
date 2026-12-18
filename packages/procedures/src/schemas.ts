/**
 * The schemas of the inputs and the outputs of the procedures. Each schema has the type of the engine. Thus a field of the
 * engine with a different type, or a new necessary field, is an error of the compiler.
 *
 * A record keeps a field that its schema does not know, as the plain functions do. A call refuses such a field at the top level.
 */
import type {
  Explanation,
  ForwardInput,
  ForwardRun,
  Job,
  JobPick,
  PickLevel,
  PolicySpec,
  Queue,
  ReservationRule,
  SchedulerEvent,
  SchedulerState,
  TickResult,
} from "@mark1russell7/scheduler";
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
  params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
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

/** The schema of the input of `scheduler.forward`. */
export const forwardInputSchema: z.ZodType<ForwardInput> = z.strictObject({
  state: stateSchema,
  policy: policySchema,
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
});

const level: z.ZodType<PickLevel> = z.looseObject({ queue: z.string(), target: z.number(), load: z.number(), aging: z.number() });

const pick: z.ZodType<JobPick> = z.looseObject({ tick: z.number(), at: z.number(), job: z.string(), queue: z.string(), levels: z.array(level) });

/** The schema of the output of `scheduler.tick` and `scheduler.replay`. */
export const tickOutputSchema: z.ZodType<TickResult> = z.looseObject({ picks: z.array(pick), state: stateSchema });

const reason: z.ZodType<Explanation["waits"][number]["reasons"][number]> = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("dependency"), job: z.string() }),
  z.looseObject({ kind: z.literal("parent"), job: z.string() }),
  z.looseObject({ kind: z.literal("capacity"), resource: z.string(), claim: z.number(), capacity: z.number() }),
  z.looseObject({ kind: z.literal("room"), resource: z.string(), amount: z.number(), free: z.number() }),
  z.looseObject({ kind: z.literal("safe-order") }),
  z.looseObject({ kind: z.literal("reservation"), job: z.string() }),
  z.looseObject({ kind: z.literal("group"), group: z.string(), jobs: z.array(z.string()) }),
  z.looseObject({ kind: z.literal("policy") }),
]);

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

/** The schema of the output of `scheduler.forward`. */
export const forwardOutputSchema: z.ZodType<ForwardRun> = z.looseObject({
  picks: z.array(
    z.looseObject({ rank: z.number(), job: z.string(), queue: z.string(), lane: z.string().nullable(), start: z.number(), end: z.number(), levels: z.array(level) }),
  ),
  ends: amounts,
  unplanned: z.array(
    z.looseObject({
      job: z.string(),
      reason: z.discriminatedUnion("kind", [
        z.looseObject({ kind: z.literal("outside"), jobs: z.array(z.string()) }),
        z.looseObject({ kind: z.literal("late"), jobs: z.array(z.string()) }),
        z.looseObject({ kind: z.literal("horizon") }),
      ]),
    }),
  ),
  horizonEnd: z.number(),
  state: stateSchema,
});
