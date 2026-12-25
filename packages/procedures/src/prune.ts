/**
 * The procedure `scheduler.prune`: a state without the ended records that no later tick reads, and the event for the history.
 *
 * The procedure uses the plain function `pruneEnded` of `@mark1russell7/scheduler` with the policies of that package.
 */
import { pruneEnded, type PruneInput, type Pruned } from "@mark1russell7/scheduler";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { policySchema, pruneEventSchema, stateSchema } from "./schemas.ts";
import { observed } from "./telemetry.ts";

/** The schema of the input of `scheduler.prune`. */
export const pruneInputSchema: z.ZodType<PruneInput> = z.strictObject({
  state: stateSchema,
  policy: policySchema.describe("The policy of the later ticks. Its window decides which records are old"),
  now: z.number().describe("The time of the prune, in milliseconds"),
  keep: z.array(z.string()).optional().describe("The ids of the jobs that keep their records, for example the dependencies of a later job"),
});

/** The schema of the output of `scheduler.prune`. */
export const pruneOutputSchema: z.ZodType<Pruned> = z.looseObject({
  event: pruneEventSchema.nullable().describe("The event for the history, or null when no record goes"),
  removed: z.number().describe("The count of the removed records"),
  state: stateSchema,
});

/** The procedure `scheduler.prune`: a state without the ended records that no later tick reads. */
export const schedulerPrune: AnyProcedure = createProcedure()
  .path(["scheduler", "prune"])
  .input(pruneInputSchema)
  .output(pruneOutputSchema)
  .meta({
    description: "Remove the ended records that no later tick of the policy reads, and give the event of the prune for the history",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: PruneInput): Promise<Pruned> =>
      observed(
        {
          path: ["scheduler", "prune"],
          policy: input.policy,
          input: { "scheduler.records": input.state.ended.length },
          output: (result: Pruned) => ({ "scheduler.records.removed": result.removed }),
        },
        () => pruneEnded(input),
      ),
  )
  .build();
