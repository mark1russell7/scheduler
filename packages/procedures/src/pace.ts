/**
 * The procedure `scheduler.pace`: the count of units that lets an account with a meter last its window.
 *
 * The procedure uses the plain function `pacePlan` of `@mark1russell7/scheduler`. The readings and the time come from the input.
 */
import { pacePlan, type PaceBasis, type PaceInput, type PacePlan } from "@mark1russell7/scheduler";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { observed } from "./telemetry.ts";

/** The schema of the input of `scheduler.pace`. */
export const paceInputSchema: z.ZodType<PaceInput> = z.strictObject({
  window: z.looseObject({ start: z.number(), end: z.number() }).describe("The window of the meter, in milliseconds"),
  now: z.number().describe("The time of the plan, in milliseconds"),
  readings: z
    .array(
      z.looseObject({
        at: z.number(),
        used: z.number().describe("The points of the meter, from 0 to 100"),
        units: z.number().describe("The mean count of the units that ran since the reading before this one"),
      }),
    )
    .describe("The readings of the meter, in the order of their times"),
  units: z.number().nullable().describe("The count of units at this time, or null for a new account"),
  rule: z
    .looseObject({
      start: z.number().optional(),
      min: z.number().optional(),
      max: z.number().optional(),
      stopAt: z.number().optional(),
      band: z.number().optional(),
      measureHours: z.number().optional(),
    })
    .optional()
    .describe("The params of the pace rule. A param with no value gets its default"),
}) as z.ZodType<PaceInput>;

const BASES = ["stop", "measure", "band"] as const satisfies readonly PaceBasis[];

/** The schema of the output of `scheduler.pace`. */
export const paceOutputSchema: z.ZodType<PacePlan> = z.looseObject({
  count: z.number().describe("The count of the units that can run at once"),
  basis: z.enum(BASES),
  used: z.number(),
  gone: z.number(),
  lead: z.number(),
  perUnitHour: z.number().nullable(),
  forecast: z.number().nullable(),
});

/** The procedure `scheduler.pace`: the count of units that lets an account with a meter last its window. */
export const schedulerPace: AnyProcedure = createProcedure()
  .path(["scheduler", "pace"])
  .input(paceInputSchema)
  .output(paceOutputSchema)
  .meta({
    description: "Compare the meter of an account with the part of its window that is gone, and give the count of units that lasts to the end",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: PaceInput): Promise<PacePlan> =>
      observed(
        {
          path: ["scheduler", "pace"],
          input: { "scheduler.pace.readings": input.readings.length },
          output: (plan: PacePlan) => ({ "scheduler.pace.count": plan.count, "scheduler.pace.used": plan.used, "scheduler.pace.lead": plan.lead }),
        },
        () => pacePlan(input),
      ),
  )
  .build();
