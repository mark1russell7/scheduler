import { checkConfig, checkSpace, configId, enumerateSpace, spaceSize } from "@mark1russell7/strategy-space";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { emptyState, stateProblems, type Job, type SchedulerState } from "./model.ts";
import { POLICIES } from "./policies.ts";
import {
  POLICY_SPACE,
  POLICY_STAGE,
  numberParam,
  policyConfig,
  policyOf,
  policyProblems,
  policyRegistry,
  policySpace,
  resolvePolicy,
  type PolicyDefinition,
  type PolicySpec,
} from "./policy.ts";
import { tick } from "./tick.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const DAY = 86_400_000;

/** The kinds of the registry of the package, in its order. */
const KINDS = ["multiqueue", "fifo", "strict-priority", "shortest-job", "shortest-remaining", "earliest-deadline", "fair-share", "stride", "lottery", "drf", "backfill", "conservative-backfill", "priority-order", "score-order", "due-order", "lease-queue"];

/** A policy for tests: it takes the first job that can start. */
const FIRST: PolicyDefinition = { kind: "first", params: [], next: (view) => (view.ready[0] === undefined ? null : { job: view.ready[0].id }) };

/** A state with six jobs in two queues and three free slots. */
function sample(): SchedulerState {
  const job = (id: string, queue: string, i: number): Job => ({ id, queue, size: 1, needs: { slot: 1 }, deps: [], priority: i % 3, affinity: null, since: T - i * DAY });
  const empty = emptyState({ queues: [{ id: "a", share: 2 }, { id: "b", share: 1 }], spill: "b" }, [{ id: "slot", capacity: 3 }]);
  return { ...empty, waiting: [job("a0", "a", 0), job("a1", "a", 1), job("a2", "a", 2), job("b0", "b", 3), job("b1", "b", 4), job("b2", "b", 5)] };
}

describe("policies as data", () => {
  it("has the multiqueue policy and the single-queue policies in the registry of the package", () => {
    expect([...POLICIES.keys()]).toEqual(KINDS);
  });

  it("makes a registry, and refuses a kind that is in the list two times", () => {
    const registry = policyRegistry([FIRST, ...POLICIES.values()]);
    expect([...registry.keys()]).toEqual(["first", ...KINDS]);
    expect(() => policyRegistry([FIRST, FIRST])).toThrow(new RangeError("The policy kind first is in the list two times."));
  });

  it("finds the problems of a policy", () => {
    expect(policyProblems({ kind: "multiqueue" }, POLICIES)).toEqual([]);
    expect(policyProblems({ kind: "multiqueue", params: { agingMs: 0, overdue: true, overdueAfterMs: DAY, overdueMaxPriority: 0 } }, POLICIES)).toEqual([]);
    expect(policyProblems({ kind: "other" }, POLICIES)).toEqual(["The policy kind other is not in the registry."]);
    expect(policyProblems({ kind: "multiqueue", params: { nope: 1 } }, POLICIES)).toEqual(["The policy multiqueue has no param nope."]);
    expect(policyProblems({ kind: "multiqueue", params: { overdueAfterMs: 5 } }, POLICIES)).toEqual(["The policy multiqueue sets the param overdueAfterMs, which is not active."]);
    expect(policyProblems({ kind: "multiqueue", params: { overdue: false, overdueMaxPriority: 1 } }, POLICIES)).toEqual([
      "The policy multiqueue sets the param overdueMaxPriority, which is not active.",
    ]);
    expect(policyProblems({ kind: "multiqueue", params: { agingMs: -1 } }, POLICIES)).toEqual([
      "The param agingMs of the policy multiqueue is not in its range: -1 is less than the min 0.",
    ]);
    expect(policyProblems({ kind: "multiqueue", params: { urgentMaxPriority: 0 } }, POLICIES)).toEqual(["The policy multiqueue sets the param urgentMaxPriority, which is not active."]);
    expect(policyProblems({ kind: "multiqueue", params: { urgent: true, urgentMaxPriority: 101 } }, POLICIES)).toEqual([
      "The param urgentMaxPriority of the policy multiqueue is not in its range: 101 is more than the max 100.",
    ]);
    expect(policyProblems({ kind: "multiqueue", params: { overdue: true, overdueMaxPriority: 1.5 } }, POLICIES)).toEqual([
      "The param overdueMaxPriority of the policy multiqueue is not in its range: 1.5 is not a whole number.",
    ]);
    expect(policyProblems({ kind: "multiqueue", params: { agingMs: "long" } }, POLICIES)).toEqual([
      'The param agingMs of the policy multiqueue is not in its range: "long" is not a finite number.',
    ]);
  });

  it("gives each active param of a policy its value or its default", () => {
    expect(resolvePolicy({ kind: "multiqueue" }, POLICIES).params).toEqual({ agingMs: DAY, servedWindowMs: DAY, overdue: false, urgent: false });
    expect(resolvePolicy({ kind: "multiqueue", params: { agingMs: 0, overdue: true } }, POLICIES).params).toEqual({
      agingMs: 0,
      servedWindowMs: DAY,
      overdue: true,
      overdueAfterMs: DAY,
      overdueMaxPriority: 1,
      urgent: false,
    });
    expect(resolvePolicy({ kind: "multiqueue", params: { urgent: true } }, POLICIES).params).toEqual({
      agingMs: DAY,
      servedWindowMs: DAY,
      overdue: false,
      urgent: true,
      urgentMaxPriority: 0,
    });
    expect(resolvePolicy({ kind: "multiqueue" }, POLICIES).definition).toBe(POLICIES.get("multiqueue"));
    expect(() => resolvePolicy({ kind: "multiqueue", params: { agingMs: -1, nope: 2 } }, POLICIES)).toThrow(
      new RangeError("The policy multiqueue has no param nope. The param agingMs of the policy multiqueue is not in its range: -1 is less than the min 0."),
    );
  });

  it("refuses a definition whose default is not in its range", () => {
    const bad: PolicyDefinition = { kind: "bad", params: [{ name: "n", kind: "int", min: 0, max: 3, default: 9 }], next: () => null };
    expect(policyProblems({ kind: "bad" }, policyRegistry([bad]))).toEqual(["The param n of the policy bad is not in its range: 9 is more than the max 3."]);
  });

  it("gives the number of a param, and refuses a param with no number", () => {
    expect(numberParam({ n: 3 }, "n")).toBe(3);
    expect(() => numberParam({ n: true }, "n")).toThrow(new RangeError("The param n has no number."));
    expect(() => numberParam({}, "n")).toThrow(RangeError);
  });
});

describe("the policies as a strategy space", () => {
  it("is a good strategy space with one stage, and each kind of policy is one option", () => {
    const space = policySpace(POLICIES);
    expect(checkSpace(space)).toEqual([]);
    expect(space.engine).toBe(POLICY_SPACE);
    expect(space.stages.map((stage) => stage.name)).toEqual([POLICY_STAGE]);
    expect(space.stages[0]?.options.map((option) => option.id)).toEqual(KINDS);
    expect(policySpace(policyRegistry([FIRST, ...POLICIES.values()])).stages[0]?.options.map((option) => option.id)).toEqual(["first", ...KINDS]);
  });

  it("changes a policy to a config of the space and back", () => {
    const policy: PolicySpec = { kind: "multiqueue", params: { agingMs: 0 } };
    expect(policyConfig(policy)).toEqual({ space: POLICY_SPACE, stages: { [POLICY_STAGE]: { option: "multiqueue", params: { agingMs: 0 } } } });
    expect(policyOf(policyConfig(policy))).toEqual(policy);
    expect(policyOf(policyConfig({ kind: "multiqueue" }))).toEqual({ kind: "multiqueue" });
    expect(() => policyOf({ space: POLICY_SPACE, stages: {} })).toThrow(new RangeError("The config has no option for the stage policy."));
    expect(() => policyOf({ space: POLICY_SPACE, stages: { [POLICY_STAGE]: null } })).toThrow(RangeError);
  });

  it("gives one id to the two spellings of a policy: with its defaults and without them", () => {
    const space = policySpace(POLICIES);
    const short = configId(space, policyConfig({ kind: "multiqueue" }));
    const long = configId(space, policyConfig({ kind: "multiqueue", params: { agingMs: DAY, servedWindowMs: DAY, overdue: false, urgent: false } }));
    expect(long).toBe(short);
    expect(configId(space, policyConfig({ kind: "multiqueue", params: { agingMs: 0 } }))).not.toBe(short);
  });

  it("agrees with the check of the space on each policy", async () => {
    const space = policySpace(POLICIES);
    const value = fc.oneof(fc.double({ min: -10, max: 400 * DAY }), fc.integer({ min: -2, max: 120 }), fc.boolean(), fc.constant("text"));
    const estimate = fc.oneof(value, fc.constantFrom("median", "quantile", "mean"));
    const params = fc.record(
      { agingMs: value, servedWindowMs: value, overdue: value, overdueAfterMs: value, overdueMaxPriority: value, urgent: value, urgentMaxPriority: value, estimate, p: value, unitMs: value, halfLifeMs: value, windowMs: value, nope: value },
      { requiredKeys: [] },
    );
    const policyArb = fc.record({ kind: fc.constantFrom(...KINDS, "multiqueue", "multiqueue", "other"), params: fc.option(params, { nil: undefined }) });
    await fc.assert(
      fc.property(policyArb, (policy) => {
        const mine = policyProblems(policy, POLICIES);
        expect(mine.length === 0).toBe(checkConfig(space, policyConfig(policy)).length === 0);
        // A good policy resolves, and a bad policy does not.
        if (mine.length === 0) expect(resolvePolicy(policy, POLICIES).definition.kind).toBe(policy.kind);
        else expect(() => resolvePolicy(policy, POLICIES)).toThrow(RangeError);
      }),
      { numRuns: 600 },
    );
  });

  it("gives samples and a grid of the space, and each one is a good policy that the tick accepts", () => {
    const space = policySpace(POLICIES);
    const configs = [...enumerateSpace(space, { mode: "sample", n: 30, seed: 7 }), ...enumerateSpace(space, { mode: "grid", levels: 2 })];
    // The grid has 60 configs of the multiqueue, 1 of fifo, 2 of strict-priority, 3 of shortest-job, 6 of shortest-remaining and 1 of earliest-deadline.
    // The share policies add 2 of fair-share, 2 of stride, 1 of lottery and 1 of drf. The backfill adds 6, and the conservative backfill adds 6.
    // The three state-order policies add 1 each. The lease queue adds 1536: 2 values of each of its 8 params, and 6 estimates and units.
    expect(configs).toHaveLength(1660);
    expect(spaceSize(space, { levels: 2 }).base).toBe(1630n);
    const state = sample();
    expect(stateProblems(state)).toEqual([]);
    const overdue = new Set<boolean>();
    const urgent = new Set<boolean>();
    for (const config of configs) {
      const policy = policyOf(config);
      expect(policyProblems(policy, POLICIES)).toEqual([]);
      overdue.add(policy.params?.["overdue"] === true);
      urgent.add(policy.params?.["urgent"] === true);
      const result = tick(state, policy, T);
      expect(result.picks).toHaveLength(3);
      expect(new Set(result.picks.map((pick) => pick.job)).size).toBe(3);
    }
    // The configs have the two values of each param that makes other params active.
    expect(overdue.size).toBe(2);
    expect(urgent.size).toBe(2);
    expect(new Set(configs.map((config) => policyOf(config).kind))).toEqual(new Set(KINDS));
  });
});
