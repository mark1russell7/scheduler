import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FORWARD_SEED, forwardHash } from "../test/forward-inputs.ts";
import { LAST, PLAN_CASES, PLAN_POLICIES, planCase, planInput, withPlanPolicy, type PlanGolden, type PlanPick } from "../test/plan-inputs.ts";
import { forwardRun, type ForwardInput } from "./forward.ts";
import { stateProblems } from "./model.ts";

/**
 * The golden record of the plans of each scenario policy: the picks of the first implementation of the forward plan.
 *
 * - `focus` has the plans of the recorded queue of work of `forward-golden.json`, with the seeded facts of `plan-inputs.ts`.
 * - `cases` has the plans of the seeded inputs of `plan-inputs.ts`, in their order.
 *
 * A pick that changes is a breaking change of a policy, so do not make the record again from this package.
 * A breaking change of the order updates only the records that it changes, and its changeset tells why.
 */
const GOLDEN = JSON.parse(readFileSync(new URL("../test/plan-golden.json", import.meta.url), "utf8")) as PlanGolden;

/** The recorded queue of work, from the record of the forward run. */
const FOCUS = planInput("focus", (JSON.parse(readFileSync(new URL("../test/forward-golden.json", import.meta.url), "utf8")) as { focus: { input: ForwardInput } }).focus.input);

/** This function gives the picks of the forward run in the form of the record. */
function plan(input: ForwardInput): PlanPick[] {
  const lanes = input.lanes?.lanes.map((lane) => lane.id) ?? [];
  const minutes = (time: number): number => Math.round((time - input.start) / 60_000);
  return forwardRun(input).picks.map((pick) => [pick.job, lanes.indexOf(pick.lane ?? ""), minutes(pick.start), minutes(pick.end)] as const);
}

describe("the plan of each scenario policy against the record of its first implementation", () => {
  it("has a record for the recorded queue and for each seeded input", () => {
    expect(GOLDEN.schema).toBe("plan-golden/1");
    expect(GOLDEN.seed).toBe(FORWARD_SEED);
    expect(GOLDEN.cases).toHaveLength(PLAN_CASES);
    // The recorded queue depends on jobs that no longer exist. It has no other problem.
    expect(stateProblems(FOCUS.state).filter((problem) => !problem.includes("depends on the unknown job"))).toEqual([]);
  });

  it.each(PLAN_POLICIES)("gives the recorded plan of a real queue of work: %s", (id) => {
    expect(forwardHash(FOCUS)).toBe(GOLDEN.focus.input);
    const picks = plan(withPlanPolicy(FOCUS, id));
    expect(picks).toEqual(GOLDEN.focus.picks[id]);
    expect(picks.length).toBeGreaterThan(200);
  });

  it.each(PLAN_POLICIES)("gives the recorded plan of each seeded input: %s", (id) => {
    let picks = 0;
    for (let index = 0; index < PLAN_CASES; index += 1) {
      const input = planCase(index);
      // The hash shows a change of the generator of the inputs.
      expect(forwardHash(input), `the input ${index}`).toBe(GOLDEN.cases[index]?.input);
      const got = plan(withPlanPolicy(input, id));
      expect(got, `the plan of the input ${index}`).toEqual(GOLDEN.cases[index]?.picks[id]);
      picks += got.length;
    }
    expect(picks).toBeGreaterThan(400);
  });

  it("has a different plan for each policy, and picks of the last tier", () => {
    const plans = PLAN_POLICIES.map((id) => JSON.stringify(GOLDEN.focus.picks[id]));
    expect(new Set(plans).size).toBe(PLAN_POLICIES.length);
    const last = new Set(FOCUS.state.waiting.filter((job) => job.queue === LAST).map((job) => job.id));
    expect(GOLDEN.focus.picks.multiqueue.some(([job]) => last.has(job))).toBe(true);
  });

  it("catches a run with no first queue, and a run with no last tier", () => {
    const changed = (map: (input: ForwardInput) => ForwardInput): number =>
      Array.from({ length: PLAN_CASES }, (_, index) => index).filter((index) => JSON.stringify(plan(map(planCase(index)))) !== JSON.stringify(GOLDEN.cases[index]?.picks.multiqueue)).length;
    expect(changed((input) => input)).toBe(0);
    const tree = (input: ForwardInput, next: ForwardInput["state"]["tree"]): ForwardInput => ({ ...input, state: { ...input.state, tree: next } });
    expect(changed((input) => tree(input, { ...input.state.tree, queues: input.state.tree.queues.map((queue) => ({ ...queue, first: false })) }))).toBeGreaterThan(3);
    expect(changed((input) => tree(input, { ...input.state.tree, queues: [...input.state.tree.queues, { id: LAST, share: 1 }], last: null }))).toBeGreaterThan(20);
  });
});
