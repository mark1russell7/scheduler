/**
 * The procedure `scheduler.slope`: the change of a series for each step over a window. The velocity of a value curve is its slope,
 * and the acceleration is the slope of the velocity.
 *
 * The procedure uses the plain function `slope` of `@mark1russell7/scheduler`.
 */
import { slope } from "@mark1russell7/scheduler";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { observed } from "./telemetry.ts";

/** The input of `scheduler.slope`. */
export interface SlopeInput {
  /** The values, one for each step. */
  readonly series: readonly number[];
  /** The count of steps of the window, a whole number of 1 or more. The default is 1. */
  readonly window?: number | undefined;
}

/** The output of `scheduler.slope`. */
export interface SlopeOutput {
  /** The slope at each entry of the series. The first one is 0. */
  readonly slope: readonly number[];
}

/** The schema of the input of `scheduler.slope`. */
export const slopeInputSchema: z.ZodType<SlopeInput> = z.strictObject({
  series: z.array(z.number()).describe("The values, one for each step, for example the value curve of a plan"),
  window: z.number().optional().describe("The count of steps of the window, a whole number of 1 or more. The default is 1"),
});

/** The schema of the output of `scheduler.slope`. */
export const slopeOutputSchema: z.ZodType<SlopeOutput> = z.looseObject({
  slope: z.array(z.number()).describe("The change for each step over the window that ends at each entry. The first one is 0"),
});

/** The procedure `scheduler.slope`: the change of a series for each step over a window. */
export const schedulerSlope: AnyProcedure = createProcedure()
  .path(["scheduler", "slope"])
  .input(slopeInputSchema)
  .output(slopeOutputSchema)
  .meta({
    description: "Give the change of a series for each step over a window: the velocity of a value curve, or the acceleration from its velocity",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: SlopeInput): Promise<SlopeOutput> =>
      observed(
        {
          path: ["scheduler", "slope"],
          input: { "scheduler.slope.entries": input.series.length, "scheduler.slope.window": input.window ?? 1 },
          output: () => ({}),
        },
        () => ({ slope: slope(input.series, input.window) }),
      ),
  )
  .build();
