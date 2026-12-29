import { seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { forwardCase, HOUR } from "../test/forward-inputs.ts";
import { deepFreeze } from "../test/support.ts";
import type { Job } from "./model.ts";
import { planPicks } from "./picks.ts";
import { JOB_PLACES, placeAt, stateAt, type JobTimes, type TimedPlan } from "./state-at.ts";

const row = (job: string, queue: string, worker: string | null, since: number, at: number, end: number): JobTimes => ({ job, queue, worker, since, at, end });

/** A plan of one hour with one job of each course: it runs at the start, it waits, it waits for another job, and it has no pick. */
const PLAN: TimedPlan = {
  start: 1000,
  running: [row("run", "a", null, 0, 500, 1200)],
  picks: [row("one", "a", "L1", 800, 1000, 1500), row("two", "b", "L1", 1200, 1500, 1800)],
  unplanned: [{ job: "far" }],
};

describe("stateAt", () => {
  it("gives the place of each job at a time, with its queue and its worker", () => {
    expect(stateAt(PLAN, 1000)).toEqual({
      at: 1000,
      jobs: [
        { job: "run", place: "worker", queue: "a", worker: null },
        { job: "one", place: "worker", queue: "a", worker: "L1" },
        { job: "two", place: "backlog", queue: "b", worker: "L1" },
        { job: "far", place: "backlog", queue: null, worker: null },
      ],
      counts: { backlog: 2, queue: 0, worker: 2, done: 0 },
    });
  });

  it("moves a job at the first instant of its next place", () => {
    const two = row("two", "b", "L1", 1200, 1500, 1800);
    expect([1199, 1200, 1499, 1500, 1799, 1800].map((at) => placeAt(two, at))).toEqual(["backlog", "queue", "queue", "worker", "worker", "done"]);
    expect([1000, 1200, 1500, 1800].map((at) => stateAt(PLAN, at).counts)).toEqual([
      { backlog: 2, queue: 0, worker: 2, done: 0 },
      { backlog: 1, queue: 1, worker: 1, done: 1 },
      { backlog: 1, queue: 0, worker: 1, done: 2 },
      { backlog: 1, queue: 0, worker: 0, done: 3 },
    ]);
  });

  it("puts a job with a duration of 0 on no worker", () => {
    expect(placeAt(row("zero", "a", "L1", 5, 10, 10), 10)).toBe("done");
  });

  it("refuses a time that is not finite, and a job that is in the plan two times", () => {
    expect(() => stateAt(PLAN, Number.NaN)).toThrow(new RangeError("The time of the state is not a finite number."));
    expect(() => stateAt(PLAN, Number.POSITIVE_INFINITY)).toThrow(new RangeError("The time of the state is not a finite number."));
    expect(() => stateAt({ ...PLAN, unplanned: [{ job: "one" }] }, 1000)).toThrow(new RangeError("The plan has the job one two times."));
  });

  it("gives a state at a time before the start of the plan: each job is in the backlog before its since", () => {
    expect(stateAt(PLAN, 999).counts).toEqual({ backlog: 2, queue: 1, worker: 1, done: 0 });
    expect(stateAt(PLAN, -1e9)).toEqual({
      at: -1e9,
      jobs: [
        { job: "run", place: "backlog", queue: "a", worker: null },
        { job: "one", place: "backlog", queue: "a", worker: "L1" },
        { job: "two", place: "backlog", queue: "b", worker: "L1" },
        { job: "far", place: "backlog", queue: null, worker: null },
      ],
      counts: { backlog: 4, queue: 0, worker: 0, done: 0 },
    });
  });

  it("gives zero counts for an empty plan, at each time", () => {
    const empty: TimedPlan = { start: 1000, picks: [], unplanned: [] };
    for (const at of [-5, 1000, 5000]) expect(stateAt(empty, at)).toEqual({ at, jobs: [], counts: { backlog: 0, queue: 0, worker: 0, done: 0 } });
  });

  it("moves a job whose end is not after its start from the queue to done with no time on a worker", () => {
    const plan: TimedPlan = { start: 0, picks: [row("zero", "a", "L1", 5, 10, 10)], unplanned: [] };
    expect([4, 5, 9, 10, 11].map((at) => stateAt(plan, at).jobs[0]?.place)).toEqual(["backlog", "queue", "queue", "done", "done"]);
    expect(() => stateAt({ ...plan, picks: [row("back", "a", "L1", 5, 10, 9)] }, 10)).toThrow(new RangeError("The times of the job back do not go forward."));
    expect(() => stateAt({ ...PLAN, running: undefined, picks: [row("bad", "a", "L1", 1000, 1300, 1200)] }, 1000)).toThrow(new RangeError("The times of the job bad do not go forward."));
  });
});

describe("the laws of stateAt on seeded plans", () => {
  // Each case is a seeded forward input, and the times start one plan length before the start and end a day after the horizon.
  const caseArb = fc.record({ index: fc.integer({ min: 0, max: 119 }), parts: fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 2, maxLength: 12 }) });

  it("has each job in exactly one place at each time, and the places of a job go in their order", async () => {
    await fc.assert(
      fc.property(caseArb, ({ index, parts }) => {
        const input = forwardCase(index);
        const plan = deepFreeze(planPicks(input));
        const all = [...input.state.running.map((run) => run.job), ...input.state.waiting].map((job) => job.id).sort();
        // The times go from one plan length before the start to one plan length after the horizon, so the state is total.
        const planLength = plan.horizonEnd - plan.start;
        const length = planLength + 24 * HOUR;
        const latestEnd = Math.max(...plan.running.map((row) => row.end), ...plan.picks.map((row) => row.end));
        const last = new Map<string, number>();
        // The instants of the changes are the hard times, so the property reads some of them too.
        const edges = plan.picks.slice(0, 4).flatMap((pick) => [pick.since, pick.at, pick.end]);
        const wide = parts.map((part) => plan.start - planLength + part * (length + 2 * planLength));
        for (const at of [...wide, ...parts.map((part) => plan.start + part * length), ...edges, plan.start - planLength, plan.horizonEnd + planLength].sort((a, b) => a - b)) {
          const state = stateAt(plan, at);
          expect(state.jobs.map((job) => job.job).sort()).toEqual(all);
          expect(Object.values(state.counts).reduce((sum, count) => sum + count, 0)).toBe(all.length);
          // The horizon law: at the horizon and after it, the plan has no job in a queue, and each job that it does not start is in the backlog.
          if (at >= plan.horizonEnd) {
            expect(state.counts.queue).toBe(0);
            expect(state.counts.backlog).toBe(plan.unplanned.length);
          }
          // At the latest end of the jobs that run and the picks, each one of them is done.
          if (at >= latestEnd) expect(state.counts.done).toBe(plan.running.length + plan.picks.length);
          for (const job of state.jobs) {
            const place = JOB_PLACES.indexOf(job.place);
            expect(place).toBeGreaterThanOrEqual(last.get(job.job) ?? 0);
            last.set(job.job, place);
          }
        }
      }),
      { numRuns: 200, seed: seedOf("state at one place") },
    );
  });

  it("has one job at most on each lane, and it starts no job before its dependencies are done", async () => {
    await fc.assert(
      fc.property(caseArb, ({ index, parts }) => {
        const input = forwardCase(index);
        const plan = planPicks(input);
        const jobs = new Map<string, Job>([...input.state.running.map((run) => run.job), ...input.state.waiting].map((job) => [job.id, job]));
        for (const part of parts) {
          // The times go from one plan length before the start to one plan length after the horizon.
          const planLength = plan.horizonEnd - plan.start;
          const at = plan.start - planLength + part * 3 * planLength;
          const state = stateAt(plan, at);
          const lanes = state.jobs.filter((job) => job.place === "worker" && job.worker !== null).map((job) => job.worker);
          expect(new Set(lanes).size).toBe(lanes.length);
          const place = new Map(state.jobs.map((job) => [job.job, job.place]));
          for (const job of state.jobs) {
            if (job.place === "backlog") continue;
            for (const dep of jobs.get(job.job)?.deps ?? []) {
              // A dependency outside the state has its end in the input.
              if (jobs.has(dep)) expect(place.get(dep)).toBe("done");
              else expect(input.outside?.[dep]).toBeLessThanOrEqual(at);
            }
          }
        }
      }),
      { numRuns: 200, seed: seedOf("state at lanes and dependencies") },
    );
  });
});
