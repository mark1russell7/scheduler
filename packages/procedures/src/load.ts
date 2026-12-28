/**
 * The procedures of a seeded load of a shared machine. `scheduler.load` gives the run of one policy, and `scheduler.loadCompare` gives
 * the score of each policy on the same jobs.
 *
 * Each procedure uses one plain function of `@mark1russell7/scheduler/load`. The seed is in the input, so the same input gives the same result.
 */
import type { PolicySpec } from "@mark1russell7/scheduler";
import { compareLoads, runLoad, type LoadComparison, type LoadInput, type LoadPolicy, type LoadRun, type LoadScore } from "@mark1russell7/scheduler/load";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { jobSchema, jobSizeSchema, policySchema, reservationSchema, resourceSchema, treeSchema } from "./schemas.ts";
import { observed, type Counts } from "./telemetry.ts";

/** The input of `scheduler.loadCompare`: the input of a load, with a list of policies in place of one policy. */
export interface LoadCompareInput extends Omit<LoadInput, "policy"> {
  /** The policies, each with its label. */
  readonly policies: readonly LoadPolicy[];
}

/** The result of `scheduler.loadCompare`. */
export interface LoadCompareResult {
  /** One row for each policy, in the order of the input. */
  readonly rows: readonly LoadComparison[];
}

const draw = z.looseObject({
  law: jobSizeSchema.describe("A fixed number or a law"),
  min: z.number().optional().describe("The smallest value. The default is 0"),
  max: z.number().optional().describe("The largest value"),
});

/** The fields of a load without its policy. */
const loadFields = {
  resources: z.array(resourceSchema).describe("The resources of the machine"),
  resource: z.string().describe("The id of the measured resource, for example memory"),
  capacitySteps: z.array(z.looseObject({ at: z.number(), capacity: z.number() })).optional().describe("The changes of the capacity of the measured resource"),
  tree: treeSchema.describe("The queues. Each queue that holds jobs has the same chance to get a burst"),
  streams: z
    .array(
      z.looseObject({
        id: z.string(),
        burstsPerHour: z.number().describe("The mean count of the bursts in one hour"),
        more: z.number().optional().describe("The chance of one more job after each job of a burst. The default is 0"),
        maxJobs: z.number().optional().describe("The largest count of the jobs of a burst. The default is 8"),
        gapMs: z.number().optional().describe("The largest time between two jobs of a burst. The default is 0"),
        kinds: z.array(
          z.looseObject({
            id: z.string(),
            share: z.number().describe("The weight of the kind in its stream"),
            durationMs: draw.describe("The real time of a job, in milliseconds"),
            use: draw.describe("The real use of the measured resource"),
            useOfLease: draw.optional().describe("The use of a job divided by its lease. The default is 1"),
            needs: z.record(z.string(), draw).optional().describe("The needs of the other resources"),
            claimOfLease: draw.optional().describe("The claim of a job divided by its lease. With no value, a job has no claim"),
            reserve: z.number().optional().describe("The room above the capacity that a job of the kind can use, for example a forced start"),
            loanMs: z.number().optional().describe("The longest time of a loan of a job, in milliseconds. The default is no loan"),
          }),
        ),
      }),
    )
    .describe("The streams of jobs"),
  lease: z.looseObject({ step: z.number().optional(), min: z.number().optional() }).optional().describe("The step and the smallest value of a lease"),
  timeError: z.number().optional().describe("The SD of the log of the expected time divided by the real time. The default is 0"),
  priorities: z.array(z.looseObject({ priority: z.number(), chance: z.number() })).optional().describe("The chance of each special priority"),
  priority: z.number().optional().describe("The priority of the other jobs. The value 0 comes first"),
  reservation: reservationSchema.optional().describe("The rule of the reservation for a large job"),
  horizonMs: z.number().describe("The length of the run, in milliseconds. The time of the call grows with it"),
  sampleMs: z.number().optional().describe("The time between two samples. The default is one minute"),
  largeFrom: z.number().optional().describe("The smallest lease of a large job"),
  seed: z.number().describe("The seed of the load. The same seed gives the same jobs"),
};

/** The schema of the input of `scheduler.load`. */
export const loadInputSchema: z.ZodType<LoadInput> = z.strictObject({ ...loadFields, policy: policySchema });

const score: z.ZodType<LoadScore> = z.looseObject({
  jobs: z.number().describe("The count of the jobs with a wait"),
  finished: z.number(),
  waiting: z.number().describe("The count of the jobs that wait at the end"),
  refused: z.number().describe("The count of the jobs that are too large for the machine"),
  waitMeanMs: z.number(),
  waitP95Ms: z.number(),
  waitMaxMs: z.number(),
  large: z.number(),
  largeWaitMeanMs: z.number(),
  useOfCapacity: z.number().describe("The real use as a part of the capacity"),
  unusedLease: z.number().describe("The part of the leases that no job uses"),
  overMs: z.number().describe("The time for which the real use is above the capacity"),
  loans: z
    .looseObject({ given: z.number(), returned: z.number(), expired: z.number(), early: z.number(), lostMs: z.number() })
    .optional()
    .describe("The counts of the loans, and the time of the runs that they stopped. A load with no kind that can borrow does not have them"),
});

/** The schema of the output of `scheduler.load`. */
export const loadOutputSchema: z.ZodType<LoadRun> = z.looseObject({
  jobs: z.array(
    z.looseObject({
      job: jobSchema,
      kind: z.string(),
      durationMs: z.number().describe("The real time of the job"),
      use: z.number().describe("The real use of the measured resource"),
      start: z.number().nullable(),
      end: z.number().nullable(),
      refused: z.boolean(),
    }),
  ),
  samples: z.array(z.looseObject({ at: z.number(), waiting: z.number(), running: z.number(), used: z.number(), held: z.number(), capacity: z.number() })),
  score,
});

/** The schema of the input of `scheduler.loadCompare`. */
export const loadCompareInputSchema: z.ZodType<LoadCompareInput> = z.strictObject({
  ...loadFields,
  policies: z
    .array(z.looseObject({ label: z.string(), policy: policySchema, reservation: reservationSchema.nullable().optional().describe("The reservation rule of this policy. The value null is no reservation") }))
    .min(1)
    .describe("The policies, in the order of the rows"),
});

/** The schema of the output of `scheduler.loadCompare`. */
export const loadCompareOutputSchema: z.ZodType<LoadCompareResult> = z.looseObject({ rows: z.array(z.looseObject({ label: z.string(), score })) });

/** This function gives the counts of the input of a load. */
function loadCounts(input: Omit<LoadInput, "policy">): Counts {
  return { "scheduler.streams": input.streams.length, "scheduler.load.hours": input.horizonMs / 3_600_000 };
}

/** The procedure `scheduler.load`: one policy on the seeded jobs of a shared machine. */
export const schedulerLoad: AnyProcedure = createProcedure()
  .path(["scheduler", "load"])
  .input(loadInputSchema)
  .output(loadOutputSchema)
  .meta({
    description: "Run a policy on a seeded stream of jobs that share a machine, and give the waits, the use of the machine and the leases that no job uses",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: LoadInput): Promise<LoadRun> =>
      observed(
        {
          path: ["scheduler", "load"],
          input: loadCounts(input),
          output: ({ score: { jobs, waiting, refused, loans } }: LoadRun) => ({
            "scheduler.jobs": jobs,
            "scheduler.waiting": waiting,
            "scheduler.load.refused": refused,
            "scheduler.loans.given": loans?.given ?? 0,
            "scheduler.loans.stopped": (loans?.expired ?? 0) + (loans?.early ?? 0),
          }),
          policy: input.policy,
        },
        () => runLoad(input),
      ),
  )
  .build();

/** The procedure `scheduler.loadCompare`: the score of each policy on the same seeded jobs. */
export const schedulerLoadCompare: AnyProcedure = createProcedure()
  .path(["scheduler", "loadCompare"])
  .input(loadCompareInputSchema)
  .output(loadCompareOutputSchema)
  .meta({
    description: "Compare policies on the same seeded stream of jobs that share a machine, and give the score of each policy",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async ({ policies, ...input }: LoadCompareInput): Promise<LoadCompareResult> =>
      observed(
        {
          path: ["scheduler", "loadCompare"],
          input: { ...loadCounts(input), "scheduler.policies": policies.length },
          output: (result: LoadCompareResult) => ({ "scheduler.jobs": result.rows[0]?.score.jobs ?? 0 }),
          policy: policies.map((each): PolicySpec => each.policy),
        },
        () => ({ rows: compareLoads(input, policies) }),
      ),
  )
  .build();
