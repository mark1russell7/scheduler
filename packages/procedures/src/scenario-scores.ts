/**
 * The procedure `scheduler.scenarioScores`: one score of a scenario for each job, by its exact formula.
 *
 * The procedure uses the plain function `scenarioScore` of `@mark1russell7/scheduler`. Each score goes in the `score` of a job, for the policy `score-order`.
 */
import { SCENARIO_SCORES, SCENARIO_SCORE_IDS, scenarioScore, type ScenarioScoreFacts, type ScenarioScoreId } from "@mark1russell7/scheduler";
import { createProcedure, PURE_EFFECTS, type AnyProcedure } from "@procedures/client/browser";
import * as z from "zod";
import { observed } from "./telemetry.ts";

/** The input of `scheduler.scenarioScores`. */
export interface ScenarioScoresInput {
  /** The id of the score. Each id names one formula. */
  readonly score: ScenarioScoreId;
  /** The jobs, with the facts that the formula reads. */
  readonly jobs: readonly (ScenarioScoreFacts & { readonly id: string })[];
}

/** The result of `scheduler.scenarioScores`. */
export interface ScenarioScoresResult {
  /** The id of the score. */
  readonly score: ScenarioScoreId;
  /** The formula of the score, with the names of the facts. */
  readonly formula: string;
  /** The score of each job, in the order of the input. */
  readonly jobs: readonly { readonly id: string; readonly score: number }[];
}

const scoreId = z.enum(SCENARIO_SCORE_IDS);

/** The schema of the input of `scheduler.scenarioScores`. */
export const scenarioScoresInputSchema: z.ZodType<ScenarioScoresInput> = z.strictObject({
  score: scoreId.describe("The id of the score. Each id names one formula"),
  jobs: z
    .array(
      z.looseObject({
        id: z.string().describe("The id of the job"),
        value: z.number().optional().describe("The value points for each day after the job ships"),
        worth: z.number().optional().describe("The worth of the job in value points"),
        priorityWeight: z.number().optional().describe("The weight of the priority of the job"),
        dependents: z.number().optional().describe("The count of the jobs that wait for this job"),
        workTime: z.number().optional().describe("The median work time of the job, above 0, in one unit for all jobs"),
        sizeWeight: z.number().optional().describe("The weight of the size class of the job, above 0"),
        tokens: z.number().optional().describe("The tokens that the job uses, above 0"),
      }),
    )
    .describe("The jobs, with the facts that the formula reads"),
});

/** The schema of the output of `scheduler.scenarioScores`. */
export const scenarioScoresOutputSchema: z.ZodType<ScenarioScoresResult> = z.looseObject({
  score: scoreId,
  formula: z.string().describe("The formula of the score, with the names of the facts"),
  jobs: z.array(z.looseObject({ id: z.string(), score: z.number() })).describe("The score of each job, in the order of the input"),
});

/** The procedure `scheduler.scenarioScores`: one score of a scenario for each job. */
export const schedulerScenarioScores: AnyProcedure = createProcedure()
  .path(["scheduler", "scenarioScores"])
  .input(scenarioScoresInputSchema)
  .output(scenarioScoresOutputSchema)
  .meta({
    description: "Give one score of a scenario for each job, by its exact formula, for example the value over the median work time",
    output: "json",
    effects: PURE_EFFECTS,
  })
  .handler(
    async (input: ScenarioScoresInput): Promise<ScenarioScoresResult> =>
      observed(
        {
          path: ["scheduler", "scenarioScores"],
          input: { "scheduler.jobs": input.jobs.length },
          output: (result: ScenarioScoresResult) => ({ "scheduler.scores.zero": result.jobs.filter((job) => job.score === 0).length }),
        },
        () => ({ score: input.score, formula: SCENARIO_SCORES[input.score].formula, jobs: input.jobs.map((job) => ({ id: job.id, score: scenarioScore(input.score, job) })) }),
      ),
  )
  .build();
