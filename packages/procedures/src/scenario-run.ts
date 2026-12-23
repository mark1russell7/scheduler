/**
 * The procedure `scheduler.scenarioRun`: the policy of the engine and the tree of queues for the policy of a scenario.
 *
 * The procedure uses the plain function `scenarioRun` of `@mark1russell7/scheduler`. The result is a part of the input of `scheduler.forward`.
 */
import { scenarioRun, type QueueTree, type ScenarioPolicy, type ScenarioRun } from "@mark1russell7/scheduler";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { policySchema, scenarioPolicySchema, treeSchema } from "./schemas.ts";
import { observed } from "./telemetry.ts";

/** The input of `scheduler.scenarioRun`: a policy that `scheduler.scenarioPolicy` gives, and the tree of the queues. */
export interface ScenarioRunInput {
  readonly policy: ScenarioPolicy;
  readonly tree: QueueTree;
}

/** The schema of the input of `scheduler.scenarioRun`. */
export const scenarioRunInputSchema: z.ZodType<ScenarioRunInput> = z.strictObject({
  policy: scenarioPolicySchema.describe("The policy of a scenario with each param, as scheduler.scenarioPolicy gives it"),
  tree: treeSchema.describe("The tree of the queues"),
});

/** The schema of the output of `scheduler.scenarioRun`. */
export const scenarioRunOutputSchema: z.ZodType<ScenarioRun> = z.looseObject({ policy: policySchema, tree: treeSchema });

/** The procedure `scheduler.scenarioRun`: the policy of the engine and the tree of queues for the policy of a scenario. */
export const schedulerScenarioRun: AnyProcedure = createProcedure()
  .path(["scheduler", "scenarioRun"])
  .input(scenarioRunInputSchema)
  .output(scenarioRunOutputSchema)
  .meta({
    description: "Give the policy of the engine and the tree of queues that run the policy of a scenario",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: ScenarioRunInput): Promise<ScenarioRun> =>
      observed(
        {
          path: ["scheduler", "scenarioRun"],
          input: { "scheduler.queues": input.tree.queues.length },
          output: (run: ScenarioRun) => ({ "scheduler.policy.params": Object.keys(run.policy.params ?? {}).length }),
        },
        () => scenarioRun(input.policy, input.tree),
      ),
  )
  .build();
