import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { SCENARIO_POLICIES } from "./scenario-policy.ts";
import { scenarioRun } from "./scenario-run.ts";
import { SCENARIO_SCORES, SCENARIO_SCORE_IDS, isScenarioScoreId, scenarioScore, type ScenarioScoreFacts, type ScenarioScoreId } from "./scenario-score.ts";
import { costOfDelayScores, valuePerSizeScores, worthScores, type SimulationInput } from "./simulate/index.ts";

const SEED = 20_261_224;
const FACTS: Required<ScenarioScoreFacts> = { value: 6, worth: 30, priorityWeight: 8, dependents: 2, workTime: 4, sizeWeight: 3, tokens: 1000 };

/** The order of the jobs by a score, the highest first. */
function order(id: ScenarioScoreId, jobs: Readonly<Record<string, ScenarioScoreFacts>>): string[] {
  return Object.entries(jobs)
    .sort(([, a], [, b]) => scenarioScore(id, b) - scenarioScore(id, a))
    .map(([name]) => name);
}

describe("the scores of a scenario", () => {
  it("gives the number of each formula", () => {
    expect(Object.fromEntries(SCENARIO_SCORE_IDS.map((id) => [id, scenarioScore(id, FACTS)]))).toEqual({
      "value-per-size": 1.5,
      "priority-reach-per-size": 8,
      "worth-per-size": 7.5,
      "worth-per-used-token": 0.03,
    });
  });

  it("gives the number that the text of the formula tells, for each input", async () => {
    const above = fc.double({ min: 0.01, max: 1e6, noNaN: true });
    const facts = fc.record({ value: above, worth: above, priorityWeight: above, dependents: fc.nat(1000), workTime: above, sizeWeight: above, tokens: above });
    await fc.assert(
      fc.property(facts, fc.constantFrom(...SCENARIO_SCORE_IDS), (given, id) => {
        const { formula, over, under } = SCENARIO_SCORES[id];
        const names = Object.keys(given) as (keyof typeof given)[];
        // The formula is a constant of the package, so the test can run it as an expression.
        const run = new Function(...names, `return ${formula};`) as (...values: number[]) => number;
        expect(scenarioScore(id, given)).toBe(run(...names.map((name) => given[name])));
        expect(names.filter((name) => new RegExp(`\\b${name}\\b`, "u").test(formula)).sort()).toEqual([...over, under].sort());
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  it("reads only the facts of its formula, and refuses a fact that is not there or is out of its range", () => {
    for (const id of SCENARIO_SCORE_IDS) {
      const { over, under } = SCENARIO_SCORES[id];
      const own = Object.fromEntries([...over, under].map((name) => [name, FACTS[name]])) as ScenarioScoreFacts;
      expect(scenarioScore(id, own)).toBe(scenarioScore(id, FACTS));
      for (const name of [...over, under]) {
        expect(() => scenarioScore(id, { ...own, [name]: undefined })).toThrow(new RangeError(`The score ${id} needs a finite number for ${name}.`));
        expect(() => scenarioScore(id, { ...own, [name]: Number.POSITIVE_INFINITY })).toThrow(RangeError);
      }
      expect(() => scenarioScore(id, { ...own, [under]: 0 })).toThrow(new RangeError(`The score ${id} needs a number above 0 for ${under}.`));
      expect(scenarioScore(id, { ...own, [over[0] as string]: 0 })).toBe(0);
    }
    expect(() => scenarioScore("value-per-size", { value: -1, workTime: 1 })).toThrow(new RangeError("The score value-per-size needs a number of 0 or more for value."));
    expect(scenarioScore("worth-per-size", { worth: -2, workTime: 1 })).toBe(-2);
  });

  it("shows that one policy name has two meanings: the two scores of cost-of-delay give two orders", () => {
    const jobs = {
      gate: { value: 1, workTime: 1, priorityWeight: 8, dependents: 4, sizeWeight: 1 },
      feature: { value: 20, workTime: 1, priorityWeight: 2, dependents: 0, sizeWeight: 1 },
    };
    expect(order("value-per-size", jobs)).toEqual(["feature", "gate"]);
    expect(order("priority-reach-per-size", jobs)).toEqual(["gate", "feature"]);
  });

  it("shows that one policy name has two meanings: the work time is not the count of the tokens", () => {
    const jobs = { slow: { worth: 10, workTime: 10, tokens: 1 }, wide: { worth: 10, workTime: 1, tokens: 10 } };
    expect(order("worth-per-size", jobs)).toEqual(["wide", "slow"]);
    expect(order("worth-per-used-token", jobs)).toEqual(["slow", "wide"]);
  });

  it("serves only policies that run score-order, and each of these policies has a score", () => {
    const tree = { queues: [{ id: "a", share: 1 }], spill: null };
    const byScore = SCENARIO_POLICIES.filter((id) => id !== "multiqueue" && id !== "fair-share" && scenarioRun({ id, params: {} }, tree).policy.kind === "score-order");
    expect([...new Set(SCENARIO_SCORE_IDS.flatMap((id) => SCENARIO_SCORES[id].policies))].sort()).toEqual([...byScore].sort());
  });

  it("is the score of the simulator", () => {
    const input: SimulationInput = { workers: 1, horizonDays: 30, policy: { kind: "strict-priority" }, runs: 1, seed: 1, jobs: [{ id: "a", size: 2, value: 6 }, { id: "b", size: 0.5, value: 3 }] };
    const simulated = { worth: [{ job: "a", estimate: 9 }, { job: "b", estimate: 1 }].map((each) => ({ ...each, low: 0, high: 10, level: 0.95, n: 1 })) };
    expect(valuePerSizeScores(input)).toEqual(costOfDelayScores(input));
    expect(costOfDelayScores(input)).toEqual({ a: scenarioScore("value-per-size", { value: 6, workTime: 2 }), b: scenarioScore("value-per-size", { value: 3, workTime: 0.5 }) });
    expect(worthScores(input, simulated)).toEqual({ a: scenarioScore("worth-per-size", { worth: 9, workTime: 2 }), b: scenarioScore("worth-per-size", { worth: 1, workTime: 0.5 }) });
  });

  it("knows its ids", () => {
    expect(SCENARIO_SCORE_IDS.every(isScenarioScoreId)).toBe(true);
    expect(["cost-of-delay", "toString", 3, null].some(isScenarioScoreId)).toBe(false);
  });
});
