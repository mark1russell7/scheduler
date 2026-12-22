/**
 * The procedures of the context plan: `scheduler.contextPlan`, `scheduler.affinity` and `scheduler.parents`.
 *
 * Each procedure uses the plain function of the entry `/context` of `@mark1russell7/scheduler`. The weights come from the input.
 * The telemetry is in the wrapper only, and a good call writes no text of its input.
 */
import {
  CONTEXT_POLICIES,
  affinityOrder,
  contextPlan,
  parentPlans,
  type AffinityCandidate,
  type AffinityOptions,
  type AffinityRank,
  type AffinitySession,
  type ContextPlan,
  type ContextPlanInput,
  type ContextWeights,
  type EpisodeTerms,
  type GroupJob,
  type ParentOptions,
  type ParentPlan,
} from "@mark1russell7/scheduler/context";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { observed } from "./telemetry.ts";

const weightsSchema: z.ZodType<ContextWeights> = z
  .looseObject({
    read: z.number().describe("The weight of one cached read token"),
    write: z.number().describe("The weight of one cache write token"),
    output: z.number().describe("The weight of one output token"),
  })
  .describe("The weight of each kind of token in the cost unit of the caller");

const termsSchema: z.ZodType<EpisodeTerms> = z
  .looseObject({
    growth: z.union([z.number(), z.looseObject({ head: z.number(), headCalls: z.number(), tail: z.number() })]).describe("The growth of the context at each call, in tokens"),
    output: z.number().describe("The mean output tokens of one call"),
    compaction: z.looseObject({ max: z.number(), after: z.number(), expiry: z.number().optional() }).describe("At max tokens, the session compacts to after tokens"),
  })
  .describe("The terms of the calls of one kind of session");

/** The schema of the input of `scheduler.contextPlan`. */
export const contextPlanInputSchema: z.ZodType<ContextPlanInput> = z.strictObject({
  calls: z.number().describe("The calls of the job with a warm session"),
  weights: weightsSchema,
  live: termsSchema.describe("The terms of the calls of a warm session"),
  cacheLifeMinutes: z.number().describe("The life of the cache, in minutes"),
  session: z.looseObject({ context: z.number().optional(), idleMinutes: z.number().optional() }).optional().describe("The warm session that can take the job"),
  clear: z.looseObject({ fixed: z.number(), job: z.number(), cached: z.number().optional(), callRatio: z.number().optional() }).optional().describe("The terms of a clear"),
  fresh: z.looseObject({ context: z.number(), cached: z.number(), terms: termsSchema.optional(), callRatio: z.number().optional() }).optional().describe("The terms of a fresh worker"),
  fork: z
    .looseObject({ parent: z.number(), job: z.number(), terms: termsSchema.optional(), callRatio: z.number().optional(), keepWarm: z.number().optional() })
    .optional()
    .describe("The terms of a fork of a warm parent"),
  compaction: z.enum(["cycle", "event"]).optional().describe("The model of the compaction: the mean over the phase, or one event at each compaction"),
});

const policySchema = z.enum(CONTEXT_POLICIES);

/** The schema of the output of `scheduler.contextPlan`. */
export const contextPlanOutputSchema: z.ZodType<ContextPlan> = z.looseObject({
  choice: policySchema,
  warm: z.enum(["continue", "resume"]).nullable(),
  costs: z.array(z.looseObject({ policy: policySchema, cost: z.number(), ratio: z.number().nullable() })),
  margin: z.number(),
});

/** The input of `scheduler.affinity`: the candidates in the order of the policy, the warm session, and the options. */
export interface AffinityInput extends AffinityOptions {
  readonly candidates: readonly AffinityCandidate[];
  readonly session: AffinitySession;
}

/** The schema of the input of `scheduler.affinity`. */
export const affinityInputSchema: z.ZodType<AffinityInput> = z.strictObject({
  candidates: z
    .array(z.looseObject({ id: z.string(), band: z.union([z.number(), z.string()]), calls: z.number(), files: z.array(z.string()) }))
    .describe("The candidate jobs, in the order of the policy"),
  session: z.looseObject({ context: z.number(), files: z.array(z.string()) }).describe("The warm session: its context in tokens and its files"),
  weights: weightsSchema,
  spread: z.number().describe("The mean share of the needed part that a fresh session holds over its calls, from 0 to 1"),
  window: z.number().optional().describe("The largest count of candidates of the first band that the term looks at"),
});

/** The schema of the output of `scheduler.affinity`. */
export const affinityOutputSchema: z.ZodType<AffinityRank[]> = z.array(
  z.looseObject({ id: z.string(), place: z.number(), share: z.number(), needed: z.number(), gain: z.number(), moved: z.boolean() }),
);

/** The input of `scheduler.parents`: the jobs and the options of the group rule. */
export interface ParentsInput extends ParentOptions {
  readonly jobs: readonly GroupJob[];
}

/** The schema of the input of `scheduler.parents`. */
export const parentsInputSchema: z.ZodType<ParentsInput> = z.strictObject({
  jobs: z.array(z.looseObject({ id: z.string(), calls: z.number(), files: z.array(z.string()) })).describe("The jobs, each with its calls and its files"),
  weights: weightsSchema,
  spread: z.number().describe("The mean share of the needed part that a fresh child holds over its calls, from 0 to 1"),
  tokens: z.record(z.string(), z.number()).optional().describe("The tokens of each named file"),
  fileTokens: z.number().describe("The tokens of a file that the map does not name"),
  minShared: z.number().optional().describe("The least count of shared files that joins two jobs in one group"),
  budget: z.number().optional().describe("The largest context of a lean parent, in tokens"),
});

const decisionSchema = z.enum(["parent", "over budget", "no gain"]);

/** The schema of the output of `scheduler.parents`. */
export const parentsOutputSchema: z.ZodType<ParentPlan[]> = z.array(
  z.looseObject({ jobs: z.array(z.string()), files: z.array(z.string()), context: z.number(), gain: z.number(), decision: decisionSchema }),
);

/** This function gives the count of the policies that an input of `scheduler.contextPlan` names. */
function policyCount(input: ContextPlanInput): number {
  return [input.session, input.session === undefined ? undefined : input.clear, input.fresh, input.fork].filter((part) => part !== undefined).length;
}

/** The procedure `scheduler.contextPlan`: the cost of each context policy for one job, and the policy with the lowest cost. */
export const schedulerContextPlan: AnyProcedure = createProcedure()
  .path(["scheduler", "contextPlan"])
  .input(contextPlanInputSchema)
  .output(contextPlanOutputSchema)
  .meta({
    description: "Give the cost of continue, resume, clear, fork and fresh for one job, and the policy with the lowest cost",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: ContextPlanInput): Promise<ContextPlan> =>
      observed(
        {
          path: ["scheduler", "contextPlan"],
          input: { "scheduler.context.calls": input.calls, "scheduler.context.policies": policyCount(input) },
          output: (plan: ContextPlan) => ({ "scheduler.context.choice": CONTEXT_POLICIES.indexOf(plan.choice), "scheduler.context.margin": plan.margin }),
        },
        () => contextPlan(input),
      ),
  )
  .build();

/** The procedure `scheduler.affinity`: the candidates of a pick in the order of the affinity term, with the gain of each. */
export const schedulerAffinity: AnyProcedure = createProcedure()
  .path(["scheduler", "affinity"])
  .input(affinityInputSchema)
  .output(affinityOutputSchema)
  .meta({
    description: "Order the candidates of a pick for one warm session by the context that a continue saves, in the first band of the policy order",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(async (input: AffinityInput): Promise<AffinityRank[]> => {
    const { candidates, session, ...options } = input;
    return observed(
      {
        path: ["scheduler", "affinity"],
        input: { "scheduler.jobs.candidates": candidates.length },
        output: (ranks: AffinityRank[]) => ({ "scheduler.jobs.moved": ranks.filter((rank) => rank.moved).length }),
      },
      () => affinityOrder(candidates, session, options),
    );
  })
  .build();

/** The procedure `scheduler.parents`: the groups of jobs that share files, and the plan of a parent session for each group. */
export const schedulerParents: AnyProcedure = createProcedure()
  .path(["scheduler", "parents"])
  .input(parentsInputSchema)
  .output(parentsOutputSchema)
  .meta({
    description: "Group the jobs that share files, and give for each group the context of a lean parent, its gain and the decision",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(async (input: ParentsInput): Promise<ParentPlan[]> => {
    const { jobs, ...options } = input;
    return observed(
      {
        path: ["scheduler", "parents"],
        input: { "scheduler.jobs": jobs.length },
        output: (plans: ParentPlan[]) => ({ "scheduler.groups": plans.length, "scheduler.groups.parent": plans.filter((plan) => plan.decision === "parent").length }),
      },
      () => parentPlans(jobs, options),
    );
  })
  .build();

/** The procedures of the context plan. */
export const contextProcedures: readonly AnyProcedure[] = [schedulerContextPlan, schedulerAffinity, schedulerParents];
