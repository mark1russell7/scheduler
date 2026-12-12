import { enumerateSpace } from "@mark1russell7/strategy-space";
import { describe, expect, it } from "vitest";
import {
  POLICIES,
  emptyState,
  forwardProblems,
  forwardRun,
  pickDifference,
  policyOf,
  policyProblems,
  policySpace,
  replay,
  stateProblems,
  type ForwardInput,
  type Job,
  type SchedulerEvent,
} from "./index.ts";
import { coreOf, tickOrder } from "../test/support.ts";
import { multiqueueOrder } from "./multiqueue/index.ts";

// These tests hold the examples of the README. Change the README and this file together.
describe("the examples of the README", () => {
  it("gives the picks of the first example", () => {
    const tree = { queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null };
    const state = emptyState(tree, [{ id: "workers", capacity: 2 }]);
    const job = (id: string, queue: string, deps: readonly string[] = []): Job => ({
      id,
      queue,
      size: 1,
      needs: { workers: 1 },
      deps,
      priority: 1,
      affinity: null,
      since: 0,
    });
    const events: SchedulerEvent[] = [
      { type: "submit", at: 0, job: job("b1", "build") },
      { type: "submit", at: 0, job: job("b2", "build") },
      { type: "submit", at: 0, job: job("d1", "docs") },
      { type: "submit", at: 0, job: job("d2", "docs", ["b1"]) },
      { type: "tick", at: 0 },
      { type: "end", at: 60_000, job: "b1" },
      { type: "tick", at: 60_000 },
    ];
    const policy = { kind: "multiqueue" };
    expect(stateProblems(state)).toEqual([]);
    const { picks, state: after } = replay(state, policy, events);
    expect(picks.map((pick) => `${pick.tick}: ${pick.job}`)).toEqual(["0: b1", "0: d1", "1: b2"]);
    expect(after.waiting.map((item) => item.id)).toEqual(["d2"]);
    expect(stateProblems(after)).toEqual([]);

    const stored = JSON.stringify({ state, policy, events, picks });
    const record = JSON.parse(stored) as { state: typeof state; policy: typeof policy; events: SchedulerEvent[]; picks: typeof picks };
    expect(pickDifference(record.picks, replay(record.state, record.policy, record.events).picks)).toBeNull();
  });

  it("gives the picks of the forward run", () => {
    const HOUR = 3_600_000;
    const job = (id: string, queue: string, size: number, deps: readonly string[] = []): Job => ({
      id,
      queue,
      size,
      needs: { workers: 1 },
      deps,
      priority: 1,
      affinity: null,
      since: 0,
    });
    const input: ForwardInput = {
      state: {
        resources: [{ id: "workers", capacity: 2 }],
        tree: { queues: [{ id: "build", share: 2 }, { id: "docs", share: 1 }], spill: null },
        waiting: [job("b1", "build", 2), job("b2", "build", 1), job("d1", "docs", 1), job("d2", "docs", 1, ["b1"])],
        running: [],
        ended: [],
        warm: [],
        seed: 0,
        ticks: 0,
      },
      policy: { kind: "multiqueue" },
      start: 0,
      horizonMs: 24 * HOUR,
      unitMs: HOUR,
      lanes: { resource: "workers", lanes: [{ id: "w1" }, { id: "w2" }] },
    };
    expect(forwardProblems(input)).toEqual([]);
    const { picks, unplanned } = forwardRun(input);
    expect(picks.map((pick) => `${pick.lane}: ${pick.job} at ${pick.start / HOUR} h`)).toEqual(["w1: b1 at 0 h", "w2: d1 at 0 h", "w2: b2 at 1 h", "w1: d2 at 2 h"]);
    expect(unplanned).toEqual([]);
  });

  it("gives the picks of the flat entry", () => {
    const candidate = (ref: string, queue: string) => ({ ref, queue, priority: 1, repo: null, since: 0 });
    const picks = multiqueueOrder({
      queues: [
        { id: "a", share: 3 },
        { id: "b", share: 1 },
      ],
      spill: null,
      candidates: [candidate("a/0", "a"), candidate("a/1", "a"), candidate("a/2", "a"), candidate("b/0", "b")],
      claims: {},
      warm: [],
      now: 0,
      agingMs: 0,
    });
    expect(picks.map((pick) => pick.candidate.ref)).toEqual(["a/0", "a/1", "b/0", "a/2"]);
  });

  it("gives the picks of the flat entry with the tiers of the overdue rule", () => {
    const DAY = 86_400_000;
    const job = (ref: string, queue: string, priority: number, since: number) => ({ ref, queue, priority, repo: null, since });
    const input = {
      queues: [
        { id: "a", share: 1 },
        { id: "b", share: 1 },
      ],
      spill: null,
      candidates: [job("a/late", "a", 1, 0), job("a/new", "a", 0, 2 * DAY), job("b/new", "b", 0, 2 * DAY)],
      claims: { b: 3 },
      warm: [],
      now: 2 * DAY,
      agingMs: 0,
    };
    expect(multiqueueOrder({ ...input, overdue: { afterMs: DAY, maxPriority: 1 } }).map((pick) => pick.candidate.ref)).toEqual(["a/new", "a/late", "b/new"]);
    const tiers = [
      { afterMs: 0, maxPriority: 0 },
      { afterMs: DAY, maxPriority: 1 },
    ];
    expect(multiqueueOrder({ ...input, overdue: tiers }).map((pick) => pick.candidate.ref)).toEqual(["a/new", "b/new", "a/late"]);
    // The params of the engine policy give the same tiers and the same picks.
    const params = { overdue: true, overdueAfterMs: DAY, overdueMaxPriority: 1, urgent: true, urgentMaxPriority: 0 };
    expect(coreOf({ ...input, overdue: tiers }).policy.params).toMatchObject(params);
    expect(tickOrder({ ...input, overdue: tiers }).map((pick) => pick.candidate.ref)).toEqual(["a/new", "b/new", "a/late"]);
  });

  it("gives good policies from the strategy space", () => {
    const space = policySpace(POLICIES);
    const policies = enumerateSpace(space, { mode: "sample", n: 30, seed: 7 }).map(policyOf);
    expect(policies).toHaveLength(30);
    for (const policy of policies) expect(policyProblems(policy, POLICIES)).toEqual([]);
  });
});
