/**
 * The procedure `scheduler.multiqueue`: the picks of the flat multiqueue, for a caller that keeps its own state.
 *
 * The procedure uses the plain function `multiqueueOrder` of `@mark1russell7/scheduler/multiqueue`. It refuses queues with a problem,
 * for example a share of 0, with the problems of `multiqueueProblems`.
 */
import { multiqueueOrder, multiqueueProblems, type MultiqueueInput, type MultiqueuePick, type PickTier } from "@mark1russell7/scheduler/multiqueue";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { observed, type Counts } from "./telemetry.ts";

/** The input of `scheduler.multiqueue`: the input of `multiqueueOrder`, and the largest count of picks. */
export interface MultiqueueCallInput extends MultiqueueInput {
  /** The largest count of picks. With no value, each candidate of a known queue gets a pick. */
  readonly limit?: number | undefined;
}

/** The result of `scheduler.multiqueue`. */
export interface MultiqueuePicks {
  /** The picks, in their order. */
  readonly picks: readonly MultiqueuePick[];
}

/** The schema of the queues of one level and their shares. */
export const queueSharesSchema: z.ZodType<MultiqueueInput["queues"]> = z
  .array(
    z.looseObject({
      id: z.string(),
      share: z.number().describe("The weight of the queue, above 0"),
      first: z.boolean().optional().describe("With true, no queue without the flag gets a pick while this queue has a candidate"),
    }),
  )
  .describe("The queues of one level and their shares");

const counts = z.record(z.string(), z.number());

const tier = z.looseObject({
  afterMs: z.number().describe("The wait after which a candidate is overdue, in milliseconds. The value 0 makes the priorities of the tier urgent"),
  maxPriority: z.number().describe("The largest priority number of the tier"),
});

/** The schema of the tiers of the overdue rule. */
export const overdueSchema: z.ZodType<NonNullable<MultiqueueInput["overdue"]>> = z.union([tier, z.array(tier)]).describe("The tiers of the overdue rule: one tier or a list of tiers");

const candidate = z.looseObject({
  ref: z.string().describe("The id of the candidate"),
  queue: z.string().describe("The id of its queue. A candidate of an unknown queue gets no pick"),
  priority: z.number().describe("The priority. The value 0 comes first"),
  repo: z.string().nullable().describe("The repository of the candidate, or null"),
  affinity: z.number().optional().describe("The part of the files of the candidate that a recent run also needed, from 0 to 1. A larger part goes before the age"),
  since: z.number().describe("The time from which the candidate waits, in milliseconds"),
});

/** The schema of the input of `scheduler.multiqueue`. */
export const multiqueueInputSchema: z.ZodType<MultiqueueCallInput> = z.strictObject({
  queues: queueSharesSchema,
  spill: z.string().nullable().describe("The id of the queue that gets each unused share, or null"),
  candidates: z.array(candidate).describe("The candidates that wait. The order of the list decides the last tie"),
  ranked: z.boolean().optional().describe("With true, the order of the candidates is their rank, and it decides after the overdue rule"),
  claims: counts.describe("The count of the live claims of each queue"),
  served: counts.optional().describe("The count of the picks of each queue in the window of the service"),
  warm: z.array(z.string()).describe("The repositories that are warm"),
  now: z.number().describe("The time of the picks, in milliseconds"),
  agingMs: z.number().describe("The wait that adds one full worker to a queue, in milliseconds. The value 0 stops the aging"),
  overdue: overdueSchema.optional(),
  limit: z.number().int().min(0).optional().describe("The largest count of picks. With no value, each candidate gets a pick"),
}) as z.ZodType<MultiqueueCallInput>;

/** The rules that give a pick. */
export const TIERS: readonly ["urgent", "overdue", "share"] = ["urgent", "overdue", "share"];

/** The schema of the output of `scheduler.multiqueue`. */
export const multiqueueOutputSchema: z.ZodType<MultiqueuePicks> = z.looseObject({
  picks: z
    .array(
      z.looseObject({
        candidate,
        target: z.number().describe("The part of the workers of the queue, with the pick"),
        load: z.number().describe("The load of the queue before the pick"),
        aging: z.number().describe("The aging of the queue, from 0 to 1"),
        tier: z.enum(TIERS).describe("The rule that gave the pick: an urgent tier, a longer overdue tier or the shares"),
      }),
    )
    .describe("The picks, in their order"),
});

/** This function gives the picks of the flat multiqueue. It refuses queues with a problem. */
function multiqueuePicks({ limit, ...input }: MultiqueueCallInput): MultiqueuePicks {
  const problems = multiqueueProblems(input.queues, input.spill);
  if (problems.length > 0) throw new RangeError(problems.join(" "));
  return { picks: multiqueueOrder(input, limit) };
}

/** This function gives the count of the picks, and the count of the picks of each tier. */
export function pickCounts({ picks }: { readonly picks: readonly { readonly tier: PickTier }[] }): Counts {
  const of = (name: PickTier): number => picks.filter((pick) => pick.tier === name).length;
  return { "scheduler.picks": picks.length, "scheduler.picks.urgent": of("urgent"), "scheduler.picks.overdue": of("overdue"), "scheduler.picks.share": of("share") };
}

/** The procedure `scheduler.multiqueue`: the picks of the flat multiqueue, each one with the rule that gave it. */
export const schedulerMultiqueue: AnyProcedure = createProcedure()
  .path(["scheduler", "multiqueue"])
  .input(multiqueueInputSchema)
  .output(multiqueueOutputSchema)
  .meta({
    description: "Give the order of the next picks over queues with shares, first queues and overdue tiers, with the rule that gave each pick",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: MultiqueueCallInput): Promise<MultiqueuePicks> =>
      observed(
        {
          path: ["scheduler", "multiqueue"],
          policy: { kind: "multiqueue" },
          input: {
            "scheduler.queues": input.queues.length,
            "scheduler.queues.first": input.queues.filter((queue) => queue.first === true).length,
            "scheduler.jobs.candidates": input.candidates.length,
          },
          output: pickCounts,
        },
        () => multiqueuePicks(input),
      ),
  )
  .build();
