import { readFileSync } from "node:fs";
import { seedOf } from "@mark1russell7/rigor-generators";
import { checkConfig, checkSpace, configId, enumerateSpace, paramProblem, spaceSize } from "@mark1russell7/strategy-space";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { POLICY_STAGE } from "./policy.ts";
import {
  SCENARIO_PARAM_ABOUT,
  SCENARIO_POLICIES,
  SCENARIO_POLICY_PARAMS,
  SCENARIO_POLICY_SPACE,
  SCENARIO_POLICY_SPACE_NAME,
  isScenarioPolicyId,
  parseScenarioPolicy,
  scenarioPolicyConfig,
  scenarioPolicyOf,
} from "./scenario-policy.ts";

/** One case of the golden record: the policy block (left out for an absent block), the policy and the problems of the first copy. */
interface GoldenCase {
  readonly input?: unknown;
  readonly policy: unknown;
  readonly problems: readonly string[];
}

const GOLDEN = JSON.parse(readFileSync(new URL("../test/scenario-policy-golden.json", import.meta.url), "utf8")) as { readonly cases: readonly GoldenCase[] };

describe("the policies of a scenario as a strategy space", () => {
  it("gives the policy and the problems of the golden record for each block", () => {
    const cases = GOLDEN.cases;
    expect(cases.length).toBeGreaterThanOrEqual(30);
    for (const entry of cases) {
      const parsed = parseScenarioPolicy(entry.input);
      expect({ policy: parsed.policy, problems: parsed.problems }, JSON.stringify(entry.input)).toEqual({ policy: entry.policy, problems: entry.problems });
    }
  });

  it("is a good space, with one option for each policy in the order of the list", () => {
    expect(checkSpace(SCENARIO_POLICY_SPACE)).toEqual([]);
    expect(SCENARIO_POLICY_SPACE.engine).toBe(SCENARIO_POLICY_SPACE_NAME);
    expect(SCENARIO_POLICY_SPACE.stages.map((stage) => stage.name)).toEqual([POLICY_STAGE]);
    expect(SCENARIO_POLICY_SPACE.stages[0]?.options.map((option) => option.id)).toEqual([...SCENARIO_POLICIES]);
    // Four policies with no param, one enum of two values, and the multiqueue with 3 levels of each of its two params: 4 + 2 + 9.
    expect(spaceSize(SCENARIO_POLICY_SPACE, { levels: 3 })).toEqual({ base: 15n, meta: 0n });
  });

  it("gives a default in its range and a text for each param of each policy", () => {
    for (const id of SCENARIO_POLICIES) {
      const params = SCENARIO_POLICY_PARAMS[id];
      for (const param of params) expect(paramProblem(param, param.default), `${id}.${param.name}`).toBeUndefined();
      expect(Object.keys(SCENARIO_PARAM_ABOUT[id]).sort(), id).toEqual(params.map((param) => param.name).sort());
    }
  });

  it("gives the id of a known policy also when a param has a problem", () => {
    expect(parseScenarioPolicy({ id: "multiqueue", params: { agingHours: -1 } })).toEqual({ policy: null, id: "multiqueue", problems: ["policy.params.agingHours needs a number from 0 to 8760."] });
    expect(parseScenarioPolicy({ id: "priority", params: [] })).toEqual({ policy: null, id: "priority", problems: ["policy.params needs an object."] });
    expect(parseScenarioPolicy({ id: "nope" }).id).toBeNull();
  });

  it("refuses a param with the name of a key of Object.prototype", () => {
    expect(parseScenarioPolicy({ id: "priority", params: { toString: 1 } }).problems).toEqual(["The policy priority has no parameter toString."]);
  });

  it("takes a param with the value undefined as a param that the block leaves out", () => {
    expect(parseScenarioPolicy({ id: "multiqueue", params: { agingHours: undefined, windowHours: 2 } })).toEqual({
      policy: { id: "multiqueue", params: { agingHours: 24, windowHours: 2 } },
      id: "multiqueue",
      problems: [],
    });
  });

  it("finds a problem in a block exactly when the config check of the space finds a break", async () => {
    const names = ["agingHours", "windowHours", "values", "speed"];
    const value = fc.oneof(fc.double({ min: -10, max: 10_000, noNaN: false }), fc.constantFrom("priors", "measured", "guess"), fc.constant(null), fc.boolean());
    await fc.assert(
      fc.property(fc.constantFrom(...SCENARIO_POLICIES), fc.dictionary(fc.constantFrom(...names), value, { maxKeys: 3 }), (id, params) => {
        const parsed = parseScenarioPolicy({ id, params });
        const breaks = checkConfig(SCENARIO_POLICY_SPACE, scenarioPolicyConfig({ id, params }));
        expect(parsed.problems.length === 0).toBe(breaks.length === 0);
        expect(parsed.policy === null).toBe(breaks.length > 0);
        if (parsed.policy !== null) expect(checkConfig(SCENARIO_POLICY_SPACE, scenarioPolicyConfig(parsed.policy))).toEqual([]);
      }),
      { numRuns: 400, seed: seedOf("scenario policy parse is the config check") },
    );
  });

  it("turns each sampled config back into a good policy block, with the same config id", () => {
    const configs = enumerateSpace(SCENARIO_POLICY_SPACE, { mode: "sample", n: 60, seed: 11 });
    expect(new Set(configs.map((config) => config.stages[POLICY_STAGE]?.option))).toEqual(new Set(SCENARIO_POLICIES));
    for (const config of configs) {
      const policy = scenarioPolicyOf(config);
      expect(parseScenarioPolicy(policy)).toEqual({ policy, id: policy.id, problems: [] });
      expect(configId(SCENARIO_POLICY_SPACE, scenarioPolicyConfig(policy))).toBe(configId(SCENARIO_POLICY_SPACE, config));
    }
  });

  it("refuses a config that breaks the config check", () => {
    expect(() => scenarioPolicyOf({ space: SCENARIO_POLICY_SPACE_NAME, stages: { [POLICY_STAGE]: { option: "random" } } })).toThrow(RangeError);
    expect(() => scenarioPolicyOf({ space: "other", stages: { [POLICY_STAGE]: { option: "priority" } } })).toThrow(RangeError);
    expect(() => scenarioPolicyOf(scenarioPolicyConfig({ id: "multiqueue", params: { agingHours: 9000 } }))).toThrow(RangeError);
  });

  it("tells the ids of the policies", () => {
    for (const id of SCENARIO_POLICIES) expect(isScenarioPolicyId(id)).toBe(true);
    for (const value of ["", "Priority", "fifo", 3, null, undefined]) expect(isScenarioPolicyId(value)).toBe(false);
  });
});
