/**
 * The procedure `scheduler.planValue`: the value curve of one plan, with its velocity and its acceleration.
 *
 * The procedure uses the plain function `planValue` of `@mark1russell7/scheduler`. The values and the times come from the input.
 */
import { planValue, type PlanValue, type PlanValueInput } from "@mark1russell7/scheduler";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { observed } from "./telemetry.ts";

/** The schema of the input of `scheduler.planValue`. */
export const planValueInputSchema: z.ZodType<PlanValueInput> = z.strictObject({
  shipped: z.array(z.looseObject({ at: z.number().describe("The end of the job, in milliseconds"), value: z.number() })).describe("The jobs that end in the plan"),
  start: z.number().describe("The start of the plan, in milliseconds"),
  days: z.number().describe("The count of the days of the curve, a whole number from 0 to 36500"),
});

/** The schema of the output of `scheduler.planValue`. */
export const planValueOutputSchema: z.ZodType<PlanValue> = z.looseObject({
  value: z.array(z.number()).describe("The value at the start and at the end of each day"),
  velocity: z.array(z.number()).describe("The change of the value on each day"),
  acceleration: z.array(z.number()).describe("The change of the velocity on each day"),
});

/** The procedure `scheduler.planValue`: the value curve of one plan, with its velocity and its acceleration. */
export const schedulerPlanValue: AnyProcedure = createProcedure()
  .path(["scheduler", "planValue"])
  .input(planValueInputSchema)
  .output(planValueOutputSchema)
  .meta({
    description: "Add the values of the jobs of a plan that end by each day, and give the curve with its velocity and its acceleration",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: PlanValueInput): Promise<PlanValue> =>
      observed(
        {
          path: ["scheduler", "planValue"],
          input: { "scheduler.jobs": input.shipped.length, "scheduler.value.days": input.days },
          output: (result: PlanValue) => ({ "scheduler.value.total": result.value.at(-1) ?? 0 }),
        },
        () => planValue(input),
      ),
  )
  .build();
