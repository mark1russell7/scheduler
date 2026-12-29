import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { emptyState, jobProblems, jobContext, stateProblems, type Job, type SchedulerState } from "../model.ts";
import { tick } from "../tick.ts";
import { STATE_ORDER_POLICIES } from "./policy.ts";

// A fixed time, so that no test reads the clock.
const T = Date.parse("2099-01-05T12:00:00Z");
const HOUR = 3_600_000;

/** This function gives a state with the jobs and one slot for each job. */
function stateOf(jobs: readonly Partial<Job>[]): SchedulerState {
  const waiting = jobs.map((job, index): Job => ({ id: `job/${index}`, queue: "a", size: 1, needs: { slot: 1 }, deps: [], priority: 0, affinity: null, since: T, ...job }));
  return { ...emptyState({ queues: [{ id: "a", share: 1 }], spill: null }, [{ id: "slot", capacity: jobs.length }]), waiting };
}

/** This function gives the numbers of the picked jobs, in the order of the picks. */
function order(kind: string, jobs: readonly Partial<Job>[]): number[] {
  const state = stateOf(jobs);
  expect(stateProblems(state)).toEqual([]);
  return tick(state, { kind }, T).picks.map((pick) => Number(pick.job.slice(4)));
}

describe("the state-order policies", () => {
  it("picks by the priority, and the order of the state decides a tie, not the wait", () => {
    const jobs = [{ priority: 1, since: T }, { priority: 0, since: T }, { priority: 1, since: T - 9 * HOUR }, { priority: 0, since: T - HOUR }];
    expect(order("priority-order", jobs)).toEqual([1, 3, 0, 2]);
    // The policy strict-priority decides the same tie by the wait.
    expect(order("strict-priority", jobs)).toEqual([3, 1, 2, 0]);
  });

  it("picks the highest score first, and a job with no score last", () => {
    expect(order("score-order", [{}, { score: 1 }, { score: 3, priority: 9 }, { score: -2 }, { score: 3 }, {}])).toEqual([2, 4, 1, 3, 0, 5]);
  });

  it("picks the earliest deadline first, then the priority, and a job with no deadline last", () => {
    const jobs = [{ priority: 2 }, { deadline: T + HOUR, priority: 1 }, { priority: 0 }, { deadline: T - HOUR, priority: 3 }, { deadline: T + HOUR, priority: 0 }];
    expect(order("due-order", jobs)).toEqual([3, 4, 1, 2, 0]);
  });

  it("refuses a score that is not a finite number", () => {
    const state = stateOf([{ score: Number.NaN }]);
    expect(jobProblems(state.waiting[0] as Job, jobContext({ ...state, waiting: [] }))).toEqual(["The job job/0 has a score that is not a finite number."]);
  });

  const job = fc.record({ priority: fc.integer({ min: 0, max: 3 }), since: fc.integer({ min: T - 9, max: T }), score: fc.option(fc.integer({ min: -2, max: 2 }), { nil: undefined }), deadline: fc.option(fc.integer({ min: T, max: T + 3 }), { nil: undefined }) });
  it("gives the stable sort of the jobs by the rank of the policy", async () => {
    await fc.assert(fc.property(fc.array(job, { minLength: 1, maxLength: 12 }), fc.constantFrom(...STATE_ORDER_POLICIES.map((policy) => policy.kind)), (jobs, kind) => {
    const infinite = Number.POSITIVE_INFINITY;
    const rank = (each: (typeof jobs)[number]): number[] => (kind === "priority-order" ? [each.priority] : kind === "score-order" ? [each.score === undefined ? infinite : -each.score] : [each.deadline ?? infinite, each.priority]);
    const compare = (a: number[], b: number[]): number => a.map((value, index) => (value === b[index] ? 0 : value < (b[index] ?? 0) ? -1 : 1)).find((value) => value !== 0) ?? 0;
    const sorted = jobs.map((each, index) => ({ index, rank: rank(each) })).sort((a, b) => compare(a.rank, b.rank));
    expect(order(kind, jobs)).toEqual(sorted.map((each) => each.index));
    }));
  });
});
