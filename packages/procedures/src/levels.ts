/**
 * The procedures of the level policies: `scheduler.levelCheck` and `scheduler.levelReorg`.
 *
 * - `scheduler.levelCheck` is the config check of a tree of boxes. It gives the problems as a value, so a refused tree is not an error.
 * - `scheduler.levelReorg` gives the steps that let one share grow: first each shrink, and then the growth.
 *
 * The procedures use the plain functions `levelProblems` and `levelReorg` of `@mark1russell7/scheduler`.
 */
import { LEVELS, LEVEL_POLICIES, levelProblems, levelReorg, type LevelAsk, type LevelReorg, type LevelTree } from "@mark1russell7/scheduler";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { observed } from "./telemetry.ts";

const policySchema = z.enum(LEVEL_POLICIES);

/** The schema of a tree of boxes with the policy of each level. The config check gives the problems of its amounts and its links. */
export const levelTreeSchema: z.ZodType<LevelTree> = z.strictObject({
  policies: z
    .strictObject({ rack: policySchema.optional(), host: policySchema.optional(), vm: policySchema.optional(), job: policySchema.optional() })
    .describe("The policy of each level. A level with no value has the policy fixed"),
  boxes: z
    .array(
      z.looseObject({
        id: z.string(),
        level: z.enum(LEVELS),
        capacity: z.number(),
        reserve: z.number().optional().describe("The amount that no share gets"),
        shares: z.array(
          z.looseObject({
            id: z.string(),
            limit: z.number().describe("The size of the share at this time"),
            floor: z.number().describe("The least size of the share"),
            step: z.number().optional().describe("The size of one step, for example of one slot"),
            box: z.string().optional().describe("The box that divides this share again"),
          }),
        ),
      }),
    )
    .describe("The boxes, each one an arbiter with a capacity"),
}) as z.ZodType<LevelTree>;

/** The result of `scheduler.levelCheck`. */
export interface LevelCheck {
  /** The problems of the tree. An empty list tells that no reorg of the tree can break a sum. */
  readonly problems: readonly string[];
}

/** The schema of the output of `scheduler.levelCheck`. */
export const levelCheckOutputSchema: z.ZodType<LevelCheck> = z.looseObject({ problems: z.array(z.string()) });

/** The input of `scheduler.levelReorg`. */
export interface LevelReorgInput {
  readonly tree: LevelTree;
  readonly ask: LevelAsk;
}

/** The schema of the input of `scheduler.levelReorg`. */
export const levelReorgInputSchema: z.ZodType<LevelReorgInput> = z.strictObject({
  tree: levelTreeSchema,
  ask: z.looseObject({ box: z.string(), share: z.string(), amount: z.number().describe("The amount above the limit of the share, in whole steps") }),
});

/** The schema of the output of `scheduler.levelReorg`. */
export const levelReorgOutputSchema: z.ZodType<LevelReorg> = z.looseObject({
  granted: z.boolean(),
  short: z.number().describe("The amount that the box does not have"),
  steps: z.array(z.looseObject({ box: z.string(), share: z.string().nullable(), from: z.number(), to: z.number() })).describe("The steps in their order"),
  tree: levelTreeSchema,
});

/** This function gives the counts of a tree for the telemetry. */
function treeCounts(tree: LevelTree): Readonly<Record<string, number>> {
  return { "scheduler.level.boxes": tree.boxes.length, "scheduler.level.shares": tree.boxes.reduce((sum, box) => sum + box.shares.length, 0) };
}

/** The procedure `scheduler.levelCheck`: the config check of the policies of the levels. */
export const schedulerLevelCheck: AnyProcedure = createProcedure()
  .path(["scheduler", "levelCheck"])
  .input(levelTreeSchema)
  .output(levelCheckOutputSchema)
  .meta({
    description: "Check the policy of each level and the boxes of a computer, and give each problem that can break a sum, for example floors over the memory",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (tree: LevelTree): Promise<LevelCheck> =>
      observed({ path: ["scheduler", "levelCheck"], input: treeCounts(tree), output: (check: LevelCheck) => ({ "scheduler.level.problems": check.problems.length }) }, () => ({ problems: levelProblems(tree) })),
  )
  .build();

/** The procedure `scheduler.levelReorg`: the steps that let one share of a box grow. */
export const schedulerLevelReorg: AnyProcedure = createProcedure()
  .path(["scheduler", "levelReorg"])
  .input(levelReorgInputSchema)
  .output(levelReorgOutputSchema)
  .meta({
    description: "Give the steps that let one share of a box grow: the other shares shrink first in the order of the policy of the level",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: LevelReorgInput): Promise<LevelReorg> =>
      observed(
        {
          path: ["scheduler", "levelReorg"],
          input: { ...treeCounts(input.tree), "scheduler.level.amount": input.ask.amount },
          output: (reorg: LevelReorg) => ({ "scheduler.level.steps": reorg.steps.length, "scheduler.level.short": reorg.short }),
        },
        () => levelReorg(input.tree, input.ask),
      ),
  )
  .build();
