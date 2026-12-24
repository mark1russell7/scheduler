/**
 * The procedure `scheduler.worth`: the worth of each item over a graph of impacts, and the detail of one item.
 *
 * The procedure uses the plain functions `worthOf`, `worthPaths` and `worthEdgesIn` of `@mark1russell7/scheduler/worth`. It refuses a graph
 * with a problem, for example a repeated ref, with the problems of `worthProblems`.
 */
import { worthEdgesIn, worthOf, worthPaths, worthProblems, type WorthEdgeIn, type WorthItem, type WorthOptions, type WorthPath, type WorthPathOptions, type WorthResult } from "@mark1russell7/scheduler/worth";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { observed } from "./telemetry.ts";

/** The input of `scheduler.worth`. */
export interface WorthCallInput {
  /** The items of the graph, with their groups and their edges. */
  readonly items: readonly WorthItem[];
  /** The days of the horizon. The default is 30. */
  readonly horizonDays?: number | undefined;
  /** The options of the calculation. */
  readonly options?: WorthOptions | undefined;
  /** The item that gets its paths and the edges that come in to it. */
  readonly detail?: (Omit<WorthPathOptions, "damping"> & { readonly ref: string }) | undefined;
}

/** The detail of one item. */
export interface WorthDetail {
  /** The ref of the item. */
  readonly ref: string;
  /** The paths of the item with the most value: the value of `worthPaths`. */
  readonly paths: readonly WorthPath[];
  /** The edges of other items that make the item faster: the value of `worthEdgesIn`. */
  readonly edgesIn: readonly WorthEdgeIn[];
}

/** The result of `scheduler.worth`: the value of `worthOf`, and the detail when the input asks for it. */
export interface WorthCallResult extends WorthResult {
  /** The detail of the item that the input names. */
  readonly detail?: WorthDetail | undefined;
}

const edgeFields = {
  to: z.string().describe("The ref of an item, or the id of a group"),
  factor: z.number().describe("The new rate of the target divided by its old rate. A factor of 1 or less gives no gain"),
};

/** The schema of the input of `scheduler.worth`. */
export const worthInputSchema: z.ZodType<WorthCallInput> = z.strictObject({
  items: z
    .array(
      z.looseObject({
        ref: z.string().describe("The id of the item"),
        value: z.number().describe("The value points for each day after the item ships"),
        valueOnce: z.number().optional().describe("The value points that come one time"),
        hours: z.number().describe("The hours of work of the item, above 0"),
        groups: z
          .array(z.looseObject({ id: z.string(), share: z.number().describe("The part of the hours that a faster group makes shorter, from 0 to 1") }))
          .optional()
          .describe("The groups of the item"),
        speeds: z.array(z.looseObject(edgeFields)).optional().describe("The items and the groups that the item makes faster"),
      }),
    )
    .describe("The items of the graph"),
  horizonDays: z.number().positive().optional().describe("The days of the horizon. The default is 30"),
  options: z
    .strictObject({
      damping: z.number().min(0).max(1).optional().describe("The part of the gain that each later edge of a path keeps. The default is 0.85"),
      maxSteps: z.number().int().min(1).max(10_000).optional().describe("The largest count of the steps of the iteration. The default is 200"),
      tolerance: z.number().min(0).optional().describe("The change of a gain that stops the iteration, as a part of the direct value of all items"),
    })
    .optional()
    .describe("The options of the calculation"),
  detail: z
    .strictObject({
      ref: z.string().describe("The ref of the item"),
      maxEdges: z.number().int().min(1).max(8).optional().describe("The largest count of the edges of a path. The default is 4"),
      limit: z.number().int().min(0).optional().describe("The largest count of the paths. The default is 10"),
    })
    .optional()
    .describe("The item that gets its paths and the edges that come in to it"),
}) as z.ZodType<WorthCallInput>;

/** The schema of the output of `scheduler.worth`. */
export const worthOutputSchema: z.ZodType<WorthCallResult> = z.looseObject({
  horizonDays: z.number(),
  damping: z.number(),
  items: z
    .array(
      z.looseObject({
        ref: z.string(),
        direct: z.number().describe("The value of the item itself over the horizon"),
        gain: z.number().describe("The value that the item brings forward in other items"),
        worth: z.number().describe("The direct value plus the gain"),
        hours: z.number(),
        perHour: z.number().describe("The worth divided by the hours"),
        edges: z.array(
          z.looseObject({
            ...edgeFields,
            kind: z.enum(["item", "group", "none"]).describe("The kind of the target. The kind none has no target in the input"),
            targets: z.number().describe("The count of the items that get faster"),
            savedHours: z.number(),
            direct: z.number().describe("The direct value that the edge brings forward in its targets"),
            through: z.number().describe("The value that the targets bring forward in other items"),
          }),
        ),
      }),
    )
    .describe("The worth of each item, in the order of the input"),
  steps: z.number().describe("The count of the steps of the iteration"),
  converged: z.boolean().describe("True when the last step changed no gain by more than the tolerance"),
  capped: z.number().describe("The count of the items whose gain is at the direct value of all items"),
  detail: z
    .looseObject({
      ref: z.string(),
      paths: z.array(z.looseObject({ refs: z.array(z.string()), worth: z.number() })).describe("The paths of the item with the most value, the largest first"),
      edgesIn: z.array(z.looseObject({ from: z.string(), ...edgeFields, worth: z.number() })).describe("The edges of other items that make the item faster, the largest first"),
    })
    .optional(),
});

/** This function gives the worth of each item. It refuses a graph with a problem and a detail of an unknown item. */
function worthCall({ items, horizonDays, options, detail }: WorthCallInput): WorthCallResult {
  const problems = worthProblems(items);
  if (detail !== undefined && !items.some((item) => item.ref === detail.ref)) problems.push(`The item ${detail.ref} of the detail is not in the list.`);
  if (problems.length > 0) throw new RangeError(problems.join(" "));
  const result = worthOf(items, horizonDays, options);
  if (detail === undefined) return result;
  const { ref, ...paths } = detail;
  return { ...result, detail: { ref, paths: worthPaths(items, ref, horizonDays, { ...paths, damping: options?.damping }), edgesIn: worthEdgesIn(items, ref, result) } };
}

/** The procedure `scheduler.worth`: the worth of each item over a graph of impacts. */
export const schedulerWorth: AnyProcedure = createProcedure()
  .path(["scheduler", "worth"])
  .input(worthInputSchema)
  .output(worthOutputSchema)
  .meta({
    description: "Give the worth of each item over a graph of impacts: its own value, and the value that it brings forward in the items that it makes faster",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: WorthCallInput): Promise<WorthCallResult> =>
      observed(
        {
          path: ["scheduler", "worth"],
          input: { "scheduler.items": input.items.length, "scheduler.edges": input.items.reduce((sum, item) => sum + (item.speeds?.length ?? 0), 0) },
          output: (result: WorthCallResult) => ({ "scheduler.worth.steps": result.steps, "scheduler.worth.converged": Number(result.converged), "scheduler.worth.capped": result.capped }),
        },
        () => worthCall(input),
      ),
  )
  .build();
