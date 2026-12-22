import { describe, expect, it } from "vitest";
import type { QueueTree } from "./model.ts";
import { POLICIES } from "./policies.ts";
import { policyProblems } from "./policy.ts";
import { SCENARIO_POLICIES, parseScenarioPolicy } from "./scenario-policy.ts";
import { scenarioRun } from "./scenario-run.ts";

const HOUR = 3_600_000;
const TREE: QueueTree = { queues: [{ id: "b", share: 3, first: true, queues: [{ id: "y", share: 2 }, { id: "x", share: 5 }] }, { id: "a", share: 1 }], spill: "a", last: "rest" };

describe("the policy of the engine for a scenario", () => {
  it.each(SCENARIO_POLICIES)("gives a policy that the registry knows, with the defaults: %s", (id) => {
    const { policy } = parseScenarioPolicy({ id });
    if (policy === null) throw new Error("The block is good.");
    const run = scenarioRun(policy, TREE);
    expect(policyProblems(run.policy, POLICIES)).toEqual([]);
    expect(run.tree.last).toBe("rest");
    if (id !== "fair-share") expect(run.tree).toBe(TREE);
  });

  it("gives the times of the multiqueue in milliseconds", () => {
    expect(scenarioRun({ id: "multiqueue", params: { agingHours: 6, windowHours: 0.5 } }, TREE).policy).toEqual({ kind: "multiqueue", params: { agingMs: 6 * HOUR, servedWindowMs: HOUR / 2 } });
    expect(() => scenarioRun({ id: "multiqueue", params: { agingHours: 6 } }, TREE)).toThrow(new RangeError("The policy multiqueue has no number for the param windowHours."));
  });

  it("gives equal shares on each level for the fair share, in the order of the ids", () => {
    expect(scenarioRun({ id: "fair-share", params: {} }, TREE)).toEqual({
      policy: { kind: "multiqueue", params: { agingMs: 0, servedWindowMs: 24 * HOUR } },
      tree: { queues: [{ id: "a", share: 1 }, { id: "b", share: 1, queues: [{ id: "x", share: 1 }, { id: "y", share: 1 }] }], spill: null, last: "rest" },
    });
  });

  it("gives the policy with the same rule for each other scenario policy", () => {
    const kinds = Object.fromEntries((["priority", "due-date", "cost-of-delay", "worth-per-token"] as const).map((id) => [id, scenarioRun({ id, params: {} }, TREE).policy.kind]));
    expect(kinds).toEqual({ priority: "priority-order", "due-date": "due-order", "cost-of-delay": "score-order", "worth-per-token": "score-order" });
  });
});
