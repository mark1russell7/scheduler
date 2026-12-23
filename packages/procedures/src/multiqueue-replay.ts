/**
 * The procedure `scheduler.multiqueueReplay`: the picks that the flat multiqueue gives at the times of a real pick history.
 *
 * The procedure uses the plain function `multiqueueReplay` of `@mark1russell7/scheduler/multiqueue`. It refuses queues or a history with
 * a problem, for example a start that is before the start in front of it.
 */
import { multiqueueReplay, type MultiqueueReplay, type MultiqueueReplayInput } from "@mark1russell7/scheduler/multiqueue";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { overdueSchema, pickCounts, queueSharesSchema, TIERS } from "./multiqueue.ts";
import { observed } from "./telemetry.ts";

const openWindow = z.looseObject({
  from: z.number().describe("The first time of the window, in milliseconds"),
  until: z.number().nullable().describe("The end of the window, in milliseconds, or null for a window with no end"),
  since: z.number().describe("The time from which the job waits, in milliseconds"),
});

const historyJob = z.looseObject({
  ref: z.string().describe("The id of the job. Two jobs do not have the same id"),
  queue: z.string().describe("The id of its queue. A job of an unknown queue gets no pick"),
  priority: z.number().describe("The priority. The value 0 comes first"),
  repo: z.string().nullable().describe("The repository of the job, or null"),
  open: z.array(openWindow).describe("The times in which a worker can take the job"),
  runMs: z.number().describe("The length of the run of the job, in milliseconds"),
});

/** The schema of the input of `scheduler.multiqueueReplay`. */
export const multiqueueReplayInputSchema: z.ZodType<MultiqueueReplayInput> = z.strictObject({
  queues: queueSharesSchema,
  spill: z.string().nullable().describe("The id of the queue that gets each unused share, or null"),
  jobs: z.array(historyJob).describe("The jobs of the history. The order of the list decides the last tie"),
  starts: z.array(z.looseObject({ at: z.number(), worker: z.string() })).describe("The starts of the history, in the order of their times: each one is a worker that took a job"),
  running: z
    .array(z.looseObject({ queue: z.string(), end: z.number() }))
    .optional()
    .describe("The runs that go on when the history starts. Each one is a claim of its queue until its end"),
  agingMs: z.number().describe("The wait that adds one full worker to a queue, in milliseconds. The value 0 stops the aging"),
  servedMs: z.number().describe("The window of the service, in milliseconds. A pick that ended in it counts in the load of its queue"),
  overdue: overdueSchema.optional(),
}) as z.ZodType<MultiqueueReplayInput>;

/** The schema of the output of `scheduler.multiqueueReplay`. */
export const multiqueueReplayOutputSchema: z.ZodType<MultiqueueReplay> = z.looseObject({
  picks: z
    .array(
      z.looseObject({
        start: z.number().describe("The place of the start in the history, from 0"),
        at: z.number(),
        worker: z.string(),
        ref: z.string().describe("The id of the job"),
        queue: z.string(),
        waitMs: z.number().describe("The wait of the job at the pick, in milliseconds"),
        tier: z.enum(TIERS).describe("The rule that gave the pick: an urgent tier, a longer overdue tier or the shares"),
        switched: z.boolean().describe("True when the job has another repository than the last known repository of the worker"),
      }),
    )
    .describe("The picks, in the order of the starts"),
  idle: z.array(z.number()).describe("The places of the starts with no pick, from 0"),
});

/** The procedure `scheduler.multiqueueReplay`: the picks of the flat multiqueue at the times of a real pick history. */
export const schedulerMultiqueueReplay: AnyProcedure = createProcedure()
  .path(["scheduler", "multiqueueReplay"])
  .input(multiqueueReplayInputSchema)
  .output(multiqueueReplayOutputSchema)
  .meta({
    description: "Replay a real pick history with the multiqueue, and give for each start the job that the policy picks, its wait and the rule that gave the pick",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: MultiqueueReplayInput): Promise<MultiqueueReplay> =>
      observed(
        {
          path: ["scheduler", "multiqueueReplay"],
          policy: { kind: "multiqueue" },
          input: { "scheduler.queues": input.queues.length, "scheduler.jobs": input.jobs.length, "scheduler.starts": input.starts.length },
          output: (result: MultiqueueReplay) => ({
            ...pickCounts(result),
            "scheduler.picks.switched": result.picks.filter((pick) => pick.switched).length,
            "scheduler.starts.idle": result.idle.length,
          }),
        },
        () => multiqueueReplay(input),
      ),
  )
  .build();
