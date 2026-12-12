import { deriveSeed, random, seedOf } from "@mark1russell7/rigor-generators";
import { equivariant, relationProperty } from "@mark1russell7/rigor-testkit/metamorphic";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { forwardCase, HOUR } from "../test/forward-inputs.ts";
import { forwardProblems, forwardRun, type ForwardInput, type ForwardRun } from "./forward.ts";
import type { Job, SchedulerState } from "./model.ts";
import { sizeQuantile, type JobSize } from "./size.ts";

const START = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;
const POLICY = { kind: "multiqueue", params: { agingMs: 0, servedWindowMs: 0 } };

/** This function gives a waiting job of the queue `a` that needs one lane. */
function job(id: string, size: JobSize, extra: Partial<Job> = {}): Job {
  return { id, queue: "a", size, needs: { lanes: 1 }, deps: [], priority: 1, affinity: null, since: START, ...extra };
}

/** This function gives the input of a run with one queue and lanes. */
function laneInput(waiting: readonly Job[], laneIds: readonly string[], extra: Partial<ForwardInput> = {}, state: Partial<SchedulerState> = {}): ForwardInput {
  return {
    state: { resources: [{ id: "lanes", capacity: laneIds.length }], tree: { queues: [{ id: "a", share: 1 }], spill: null }, waiting, running: [], ended: [], warm: [], seed: 0, ticks: 0, ...state },
    policy: POLICY,
    start: START,
    horizonMs: 24 * HOUR,
    unitMs: HOUR,
    lanes: { resource: "lanes", lanes: laneIds.map((id) => ({ id })) },
    ...extra,
  };
}

/** This function gives the job, the lane and the start and end in hours after the start of each pick. */
function hours(run: ForwardRun): (readonly [string, string | null, number, number])[] {
  return run.picks.map((pick) => [pick.job, pick.lane, (pick.start - START) / HOUR, (pick.end - START) / HOUR] as const);
}

describe("forwardRun with lanes", () => {
  it("gives each free lane one pick, and starts a job when its dependency ends", () => {
    const run = forwardRun(laneInput([job("x", 2, { priority: 0 }), job("y", 1), job("z", 1, { deps: ["x"] })], ["L1", "L2"]));
    expect(hours(run)).toEqual([["x", "L1", 0, 2], ["y", "L2", 0, 1], ["z", "L1", 2, 3]]);
    expect(run.ends).toEqual({ x: START + 2 * HOUR, y: START + HOUR, z: START + 3 * HOUR });
    expect(run.unplanned).toEqual([]);
    expect(run.horizonEnd).toBe(START + 24 * HOUR);
  });

  it("prefers the job with the warm key of the lane, and the lane keeps the key of its last job", () => {
    const jobs = [job("p", 1, { affinity: "k1", since: START - 2 * HOUR }), job("q", 1, { affinity: "k2", since: START - HOUR })];
    // With no warm key, the oldest job comes first.
    expect(hours(forwardRun(laneInput(jobs, ["L1"]))).map(([id]) => id)).toEqual(["p", "q"]);
    const warm = laneInput(jobs, ["L1"], { lanes: { resource: "lanes", lanes: [{ id: "L1", warm: "k2" }] } });
    expect(hours(forwardRun(warm)).map(([id]) => id)).toEqual(["q", "p"]);
  });

  it("runs the jobs of the start on no lane, and their ends count for their queues", () => {
    const running = [{ job: { ...job("r", 1), needs: {} }, start: START - HOUR }];
    const input = laneInput([job("w", 1, { deps: ["r"] })], ["L1"], { ends: { r: START + 30 * MINUTE }, policy: { kind: "multiqueue", params: { agingMs: 0, servedWindowMs: HOUR } } }, { running });
    const run = forwardRun(input);
    expect(hours(run)).toEqual([["w", "L1", 0.5, 1.5]]);
    // The load of the queue at the pick is the run of r in the window of the service.
    expect(run.picks[0]?.levels[0]?.load).toBe(1);
    // The run stops when no job waits. Thus its last state has the end of r and the run of w.
    expect(run.state.ended.map((record) => [record.id, record.end])).toEqual([["r", START + 30 * MINUTE]]);
    expect(run.state.running.map((each) => [each.job.id, each.start])).toEqual([["w", START + 30 * MINUTE]]);
  });

  it("starts a job when a job outside the state ends", () => {
    const run = forwardRun(laneInput([job("w", 1, { deps: ["outside/1"] })], ["L1"], { outside: { "outside/1": START + 45 * MINUTE } }));
    expect(hours(run)).toEqual([["w", "L1", 0.75, 1.75]]);
  });

  it("gives the reason of each job that does not start", () => {
    const input = laneInput(
      [job("long", 20), job("next", 10), job("after", 1, { deps: ["next"] }), job("gone", 1, { deps: ["nowhere"] })],
      ["L1"],
    );
    const run = forwardRun(input);
    expect(hours(run)).toEqual([["long", "L1", 0, 20], ["next", "L1", 20, 30]]);
    expect(run.unplanned).toEqual([
      { job: "after", reason: { kind: "late", jobs: ["next"] } },
      { job: "gone", reason: { kind: "outside", jobs: ["nowhere"] } },
    ]);
    // The job two can start only at 25 h, after the horizon of 24 h.
    const crowded = forwardRun(laneInput([job("one", 25), job("two", 1)], ["L1"]));
    expect(crowded.unplanned).toEqual([{ job: "two", reason: { kind: "horizon" } }]);
  });

  it("keeps the clock at a time while a job of size 0 ends at its start", () => {
    const run = forwardRun(laneInput([job("zero", 0, { priority: 0 }), job("one", 1)], ["L1"]));
    expect(hours(run)).toEqual([["zero", "L1", 0, 0], ["one", "L1", 0, 1]]);
  });
});

describe("forwardRun without lanes", () => {
  it("starts each job that fits at each time, and gives no lane", () => {
    const cpu = (id: string): Job => ({ ...job(id, 1), needs: { cpu: 1 } });
    const input: ForwardInput = {
      state: { resources: [{ id: "cpu", capacity: 2 }], tree: { queues: [{ id: "a", share: 1 }], spill: null }, waiting: [cpu("c1"), cpu("c2"), cpu("c3")], running: [], ended: [], warm: [], seed: 0, ticks: 0 },
      policy: POLICY,
      start: START,
      horizonMs: 24 * HOUR,
      unitMs: HOUR,
    };
    expect(hours(forwardRun(input))).toEqual([["c1", null, 0, 1], ["c2", null, 0, 1], ["c3", null, 1, 2]]);
  });
});

describe("the durations of a forward run", () => {
  const law: JobSize = { family: "lognormal", mu: 0, sigma: 0.8 };

  it("takes the median of each law by default", () => {
    const run = forwardRun(laneInput([job("m", law)], ["L1"]));
    expect(run.picks[0]?.end).toBe(START + sizeQuantile(law, 0.5, 0) * HOUR);
  });

  it("takes one seeded draw from each law, and the same seed gives the same run", () => {
    const input = laneInput([job("d1", law), job("d2", law)], ["L1"], { durations: { kind: "draw", seed: 7 } });
    const run = forwardRun(input);
    const expected = sizeQuantile(law, random(deriveSeed(7, "size d1")).next(), 7) * HOUR;
    expect(run.picks[0]?.end).toBe(START + expected);
    expect(forwardRun(input)).toEqual(run);
    expect(forwardRun({ ...input, durations: { kind: "draw", seed: 8 } }).picks[0]?.end).not.toBe(run.picks[0]?.end);
  });
});

describe("forwardProblems", () => {
  it("accepts a good input, also with a dependency on a job that is not in the state", () => {
    expect(forwardProblems(laneInput([job("w", 1, { deps: ["nowhere"] })], ["L1"]))).toEqual([]);
    for (let index = 0; index < 40; index += 1) expect(forwardProblems(forwardCase(index)), `the input ${index}`).toEqual([]);
  });

  it("names each problem of an input", () => {
    const good = laneInput([job("w", 1)], ["L1", "L2"]);
    const problems = (input: ForwardInput): string[] => forwardProblems(input);
    expect(problems({ ...good, horizonMs: 0 })).toEqual(["The horizon needs a finite length above 0."]);
    expect(problems({ ...good, start: Number.NaN })).toEqual(["The start of the run is not a finite number."]);
    expect(problems({ ...good, unitMs: -1 })).toEqual(["The unit of the sizes needs a finite length above 0."]);
    expect(problems({ ...good, durations: { kind: "quantile", p: 2 } })).toEqual(["The quantile of the durations needs a probability from 0 to 1."]);
    expect(problems({ ...good, policy: { kind: "nothing" } })).not.toEqual([]);
    expect(problems({ ...good, lanes: { resource: "lanes", lanes: [{ id: "L1" }, { id: "L1" }] } })).toContain("The lane L1 is in the list two times.");
    expect(problems({ ...good, lanes: { resource: "lanes", lanes: [{ id: "L1" }] } })).toEqual(["The resource lanes has the capacity 2, but the run has 1 lanes."]);
    expect(problems({ ...good, lanes: { resource: "cpu", lanes: [{ id: "L1" }, { id: "L2" }] } })).toEqual([
      "The lanes are units of the unknown resource cpu.",
      "The job w waits, so it needs 1 of the resource cpu: one lane.",
    ]);
    expect(problems(laneInput([{ ...job("w", 1), needs: { lanes: 2 } }], ["L1", "L2"]))).toEqual(["The job w waits, so it needs 1 of the resource lanes: one lane."]);
    const running = [{ job: job("r", 1), start: START }];
    expect(problems(laneInput([], ["L1"], {}, { running }))).toEqual(["The job r runs at the start, so it holds no lane and needs 0 of the resource lanes."]);
    const free = [{ job: { ...job("r", 1), needs: {} }, start: START }];
    expect(problems(laneInput([], ["L1"], { ends: { r: START - 1 } }, { running: free }))).toEqual(["The planned end of the job r is not a finite time after its start."]);
    expect(problems(laneInput([], ["L1"], { ends: { other: START } }))).toEqual(["The planned end of other is for a job that does not run at the start."]);
    expect(problems(laneInput([job("w", 1)], ["L1"], { outside: { w: START } }))).toEqual(["The job w is in the state, so it has no end outside the state."]);
    const nested = laneInput([job("w", 1), job("n", 1, { parent: "w" })], ["L1"]);
    expect(problems(nested)).toContain("The job n runs inside the job w. The forward run does not take nested jobs.");
    expect(problems(laneInput([job("w", { family: "lognormal", mu: 0, sigma: 1 })], ["L1"], { durations: { kind: "quantile", p: 1 } }))).toEqual([
      "The job w has a duration that is not a finite number of 0 or more.",
    ]);
  });

  it("makes the run throw a RangeError for an input with a problem", () => {
    expect(() => forwardRun({ ...laneInput([job("w", 1)], ["L1"]), horizonMs: -1 })).toThrow(RangeError);
  });
});

/** This function gives the end of a dependency in a run. It is a planned end, an end outside the state or a complete record. */
function depEnd(input: ForwardInput, run: ForwardRun, dep: string): number {
  const record = input.state.ended.find((each) => each.id === dep && each.done);
  return run.ends[dep] ?? input.outside?.[dep] ?? record?.end ?? Number.POSITIVE_INFINITY;
}

const inputs = fc.nat({ max: 100_000 }).map((index) => forwardCase(index));

describe("the laws of the forward run", () => {
  it("keeps each law on seeded inputs", () => {
    fc.assert(
      fc.property(inputs, (input) => {
        const run = forwardRun(input);
        const unit = input.unitMs ?? 1;
        const waiting = new Map(input.state.waiting.map((each) => [each.id, each]));
        // Each job that waits at the start is a pick or a job that does not start, one time.
        expect([...run.picks.map((pick) => pick.job), ...run.unplanned.map((each) => each.job)].sort()).toEqual([...waiting.keys()].sort());
        const busy = new Map<string, number>();
        for (const pick of run.picks) {
          const item = waiting.get(pick.job) as Job;
          expect(pick.start).toBeGreaterThanOrEqual(input.start);
          expect(pick.start).toBeLessThan(run.horizonEnd);
          expect(pick.end).toBe(pick.start + (item.size as number) * unit);
          // A lane runs one job at a time.
          expect(pick.start).toBeGreaterThanOrEqual(busy.get(pick.lane ?? "") ?? input.start);
          busy.set(pick.lane ?? "", pick.end);
          // A job starts after each of its dependencies ends.
          for (const dep of item.deps) expect(depEnd(input, run, dep)).toBeLessThanOrEqual(pick.start);
        }
        // The same input gives the same run.
        expect(forwardRun(input)).toEqual(run);
      }),
      { numRuns: 150, seed: seedOf("WS-167 forward laws") },
    );
  });

  it("moves each pick by the same time when each time of the input moves", () => {
    const shiftInput = (input: ForwardInput, by: number): ForwardInput => {
      const moveJob = (each: Job): Job => ({ ...each, since: each.since + by });
      const move = (record: Readonly<Record<string, number>> | undefined): Record<string, number> => Object.fromEntries(Object.entries(record ?? {}).map(([id, at]) => [id, at + by]));
      const { state } = input;
      return {
        ...input,
        start: input.start + by,
        ends: move(input.ends),
        outside: move(input.outside),
        state: {
          ...state,
          waiting: state.waiting.map(moveJob),
          running: state.running.map((run) => ({ job: moveJob(run.job), start: run.start + by })),
          ended: state.ended.map((record) => ({ ...record, start: record.start + by, end: record.end + by })),
        },
      };
    };
    type Output = { readonly picks: ForwardRun["picks"]; readonly unplanned: ForwardRun["unplanned"] };
    const shift = equivariant<ForwardInput, Output, number>("a move of each time", {
      param: fc.integer({ min: -10_000, max: 10_000 }).map((count) => count * MINUTE),
      change: shiftInput,
      map: (output, by) => ({ ...output, picks: output.picks.map((pick) => ({ ...pick, start: pick.start + by, end: pick.end + by })) }),
    });
    const run = (input: ForwardInput): Output => {
      const { picks, unplanned } = forwardRun(input);
      return { picks, unplanned };
    };
    fc.assert(relationProperty(run, shift, inputs), { numRuns: 100, seed: seedOf("WS-167 time shift") });
  });
});
