/**
 * The scores of a scenario: the exact formula of each number that the policy `score-order` can sort by.
 *
 * - The policies `cost-of-delay` and `worth-per-token` of a scenario name a goal. They do not name the formula, because the caller sets the score of each job.
 * - Two callers can thus use one policy name for two formulas. A score id names one formula, so it is the second name of each meaning.
 * - `SCENARIO_SCORES` gives the formula, the facts and the policies of each score as data. `scenarioScore` calculates one score.
 * - The module is pure. It reads no file and no clock.
 */
import type { ScenarioPolicyId } from "./scenario-policy.ts";

/** The facts of a job that a score can read. Each score reads two or three of them. */
export interface ScenarioScoreFacts {
  /** The value points for each day after the job ships. */
  readonly value?: number | undefined;
  /** The worth of the job in value points, for example `worth` of `worthOf`, or the estimate of a simulation. */
  readonly worth?: number | undefined;
  /** The weight of the priority of the job. The caller has the table of the weights. */
  readonly priorityWeight?: number | undefined;
  /** The count of the jobs that wait for this job. */
  readonly dependents?: number | undefined;
  /** The median work time of the job, above 0. Use one unit for all jobs, because the unit does not change the order. */
  readonly workTime?: number | undefined;
  /** The weight of the size class of the job, above 0. The caller has the table of the weights. */
  readonly sizeWeight?: number | undefined;
  /** The tokens that the job uses, above 0. */
  readonly tokens?: number | undefined;
}

/** The name of a fact of a score. */
export type ScenarioScoreFact = keyof ScenarioScoreFacts;

/** The ids of the scores. Each id names one formula. */
export const SCENARIO_SCORE_IDS = ["value-per-size", "priority-reach-per-size", "worth-per-size", "worth-per-used-token"] as const;

/** The id of a score of a scenario. */
export type ScenarioScoreId = (typeof SCENARIO_SCORE_IDS)[number];

/** The exact definition of a score. */
export interface ScenarioScoreRule {
  /** The formula, with the names of the facts. */
  readonly formula: string;
  /** The facts above the line of the formula. Each one is 0 or more, and the `worth` can also be below 0. */
  readonly over: readonly ScenarioScoreFact[];
  /** The fact below the line of the formula. It is above 0. */
  readonly under: ScenarioScoreFact;
  /** The policies of a scenario that the score can serve. */
  readonly policies: readonly ScenarioPolicyId[];
  /** The meaning of the score, for a person. */
  readonly about: string;
}

/** The exact definition of each score. */
export const SCENARIO_SCORES: Readonly<Record<ScenarioScoreId, ScenarioScoreRule>> = {
  "value-per-size": {
    formula: "value / workTime",
    over: ["value"],
    under: "workTime",
    policies: ["cost-of-delay", "worth-per-token"],
    about: "The value that one day of delay loses, divided by the median work time. It is the usual cost of delay over the duration.",
  },
  "priority-reach-per-size": {
    formula: "priorityWeight * (1 + dependents) / sizeWeight",
    over: ["priorityWeight", "dependents"],
    under: "sizeWeight",
    policies: ["cost-of-delay"],
    about: "The weight of the priority, times the job and the jobs that wait for it, divided by the weight of the size class. It needs no value of a job.",
  },
  "worth-per-size": {
    formula: "worth / workTime",
    over: ["worth"],
    under: "workTime",
    policies: ["worth-per-token"],
    about: "The worth of the job divided by the median work time. The work time stands for the tokens, when no count of tokens is known.",
  },
  "worth-per-used-token": {
    formula: "worth / tokens",
    over: ["worth"],
    under: "tokens",
    policies: ["worth-per-token"],
    about: "The worth of the job divided by the tokens that it uses.",
  },
};

/** This function tells if a value is the id of a score. */
export function isScenarioScoreId(value: unknown): value is ScenarioScoreId {
  return typeof value === "string" && (SCENARIO_SCORE_IDS as readonly string[]).includes(value);
}

/**
 * This function gives a fact of a job.
 *
 * @throws RangeError when the fact is not there or is out of its range
 */
function fact(id: ScenarioScoreId, facts: ScenarioScoreFacts, name: ScenarioScoreFact): number {
  const value = facts[name];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new RangeError(`The score ${id} needs a finite number for ${name}.`);
  if (name === SCENARIO_SCORES[id].under ? value <= 0 : value < 0 && name !== "worth") throw new RangeError(`The score ${id} needs a number ${name === SCENARIO_SCORES[id].under ? "above 0" : "of 0 or more"} for ${name}.`);
  return value;
}

/**
 * This function gives a score of a job by the formula of `SCENARIO_SCORES`. Put it in the `score` of the job, and run the policy `score-order`.
 *
 * - The function reads only the facts of its formula.
 * - Do not mix two scores in one run. The numbers of two formulas have different units.
 *
 * @throws RangeError when a fact of the formula is not there or is out of its range
 */
export function scenarioScore(id: ScenarioScoreId, facts: ScenarioScoreFacts): number {
  const under = fact(id, facts, SCENARIO_SCORES[id].under);
  switch (id) {
    case "value-per-size":
      return fact(id, facts, "value") / under;
    case "priority-reach-per-size":
      return (fact(id, facts, "priorityWeight") * (1 + fact(id, facts, "dependents"))) / under;
    case "worth-per-size":
    case "worth-per-used-token":
      return fact(id, facts, "worth") / under;
  }
}
