import { describe, expect, it } from "vitest";
import { withLastTier } from "./last-tier.ts";
import { emptyState, stateProblems, type Job, type QueueTree, type SchedulerState } from "./model.ts";
import { FIFO_POLICY } from "./single-queue/policy.ts";
import { tick } from "./tick.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const DAY = 86_400_000;
const TREE: QueueTree = { queues: [{ id: "a", share: 1 }, { id: "b", share: 1 }], spill: null, last: "rest" };

/** The policies of the registry that read the tree. */
const TREE_POLICIES = ["multiqueue", "fair-share", "stride", "lottery", "drf"];

/** This function gives a state with one job for each queue of the list, and an amount of slots. */
function stateOf(queues: readonly string[], capacity: number, tree: QueueTree = TREE): SchedulerState {
  const waiting = queues.map((queue, index): Job => ({ id: `${queue}/${index}`, queue, size: 1, needs: { slot: 1 }, deps: [], priority: 5, affinity: null, since: T - index * DAY }));
  return { ...emptyState(tree, [{ id: "slot", capacity }]), waiting };
}

describe("the last tier of the tree", () => {
  it.each(TREE_POLICIES)("starts a job of the last tier only when no other queue gives a pick: %s", (kind) => {
    const state = stateOf(["rest", "a", "rest", "b"], 4);
    expect(stateProblems(state)).toEqual([]);
    const picks = tick(state, { kind }, T).picks;
    expect(picks.slice(0, 2).map((pick) => pick.job).sort()).toEqual(["a/1", "b/3"]);
    // The jobs of the last tier start in the order of the state, also when a later job waits longer. They have no levels.
    expect(picks.slice(2).map((pick) => [pick.job, pick.levels])).toEqual([["rest/0", []], ["rest/2", []]]);
  });

  it.each(TREE_POLICIES)("does not change the picks of the other queues: %s", (kind) => {
    const others = ["a", "a", "b", "a"];
    const { last: _, ...tree } = TREE;
    const plain = tick(stateOf(others, 4, tree), { kind }, T).picks;
    const mixed = tick(stateOf([...others, "rest", "rest"], 4), { kind }, T).picks;
    expect(mixed).toEqual(plain);
  });

  it("gives no pick of the last tier when the tree has none", () => {
    const { last: _, ...tree } = TREE;
    const state = stateOf(["rest"], 1, tree);
    expect(stateProblems(state)).not.toEqual([]);
    expect(withLastTier({ ...FIFO_POLICY, next: () => null }).next({ now: T, state, tree, ready: state.waiting } as never, {})).toBeNull();
  });

  it("refuses a last tier with no id, and one that is a queue of the tree too", () => {
    expect(stateProblems(stateOf([], 1, { ...TREE, last: " " }))).toEqual(["The last tier needs the id of a queue."]);
    expect(stateProblems(stateOf([], 1, { ...TREE, last: "b" }))).toEqual(["The queue b of the last tier is in the list of queues too."]);
    expect(stateProblems(stateOf([], 1, { ...TREE, last: null }))).toEqual([]);
  });
});

describe("the first queue and the tier of a pick", () => {
  it("gives each pick to the first queue while it has a job, also over an overdue job of another queue", () => {
    const tree: QueueTree = { queues: [{ id: "a", share: 9 }, { id: "b", share: 1, first: true }], spill: "a" };
    const state = stateOf(["a", "a", "b", "b"], 3, tree);
    const policy = { kind: "multiqueue", params: { overdue: true, overdueAfterMs: 0, overdueMaxPriority: 9 } };
    expect(stateProblems(state)).toEqual([]);
    expect(tick(state, policy, T).picks.map((pick) => pick.job.slice(0, 1))).toEqual(["b", "b", "a"]);
    // The jobs of the queue a wait longer here. With no first queue, the oldest overdue job goes first on each pick.
    expect(tick(stateOf(["b", "b", "a", "a"], 3, tree), policy, T).picks.map((pick) => pick.job)).toEqual(["b/1", "b/0", "a/3"]);
    expect(tick(stateOf(["b", "b", "a", "a"], 3, { ...tree, queues: [{ id: "a", share: 9 }, { id: "b", share: 1 }] }), policy, T).picks.map((pick) => pick.job)).toEqual(["a/3", "a/2", "b/1"]);
  });

  it("tells the rule that gave the pick: urgent, overdue or the shares", () => {
    const tierOf = (params: Record<string, number | boolean>, job: Partial<Job>): string | undefined => {
      const state = stateOf(["a"], 1);
      return tick({ ...state, waiting: state.waiting.map((each) => ({ ...each, ...job })) }, { kind: "multiqueue", params }, T).picks[0]?.levels[0]?.tier;
    };
    const both = { overdue: true, overdueAfterMs: DAY, overdueMaxPriority: 1, urgent: true, urgentMaxPriority: 0 };
    expect(tierOf(both, { priority: 0 })).toBe("urgent");
    expect(tierOf(both, { priority: 1, since: T - DAY })).toBe("overdue");
    expect(tierOf(both, { priority: 1, since: T - DAY + 1 })).toBeUndefined();
    expect(tierOf(both, { priority: 2, since: T - 9 * DAY })).toBeUndefined();
  });
});
