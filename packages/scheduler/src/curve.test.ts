import { random, seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { slope, sumByDay } from "./curve.ts";
import { dailyChange, planValue } from "./plan-value.ts";
import { simulate, type SimulationInput, type SimulationJob } from "./simulate/index.ts";

const DAY = 86_400_000;

const seriesArb = fc.array(fc.integer({ min: -500, max: 500 }), { maxLength: 30 });
const windowArb = fc.integer({ min: 1, max: 12 });

/** This function checks two series entry by entry, with the tolerance of a sum of floating-point numbers. */
function near(got: readonly number[], want: readonly number[]): void {
  expect(got).toHaveLength(want.length);
  got.forEach((value, at) => expect(value).toBeCloseTo(want[at] as number, 8));
}

describe("the slope of a series", () => {
  it("gives the change for each step over the window, with a shorter window at the start", () => {
    expect(slope([1, 3, 3, 9])).toEqual([0, 2, 0, 6]);
    expect(slope([1, 3, 3, 9], 2)).toEqual([0, 2, 1, 3]);
    expect(slope([1, 3, 3, 9], 100)).toEqual([0, 2, 1, 8 / 3]);
    expect(slope([])).toEqual([]);
    expect(slope([5], 3)).toEqual([0]);
  });

  it("refuses a window that is not a whole number of 1 or more", () => {
    for (const window of [0, -1, 1.5, Number.NaN, Infinity]) expect(() => slope([1, 2], window)).toThrow(new RangeError("The window of a slope needs a whole number of 1 or more."));
  });

  it("has the series as its sum: the slopes with a window of 1 add up to the series again", async () => {
    await fc.assert(
      fc.property(seriesArb, (series) => {
        let sum = series[0] ?? 0;
        expect(slope(series).map((change) => (sum += change))).toEqual(series);
      }),
      { numRuns: 300, seed: seedOf("slope and sum") },
    );
  });

  it("is the mean of the slopes of the single steps of its window", async () => {
    await fc.assert(
      fc.property(seriesArb, windowArb, (series, window) => {
        const steps = slope(series);
        near(slope(series, window), series.map((_, at) => {
          const last = steps.slice(Math.max(1, at - window + 1), at + 1);
          return last.length === 0 ? 0 : last.reduce((sum, step) => sum + step, 0) / last.length;
        }));
      }),
      { numRuns: 300, seed: seedOf("slope of a window") },
    );
  });

  it("is linear, and a straight line has its own rate at each entry after the first", async () => {
    await fc.assert(
      fc.property(fc.array(fc.tuple(fc.integer({ min: -500, max: 500 }), fc.integer({ min: -500, max: 500 })), { maxLength: 30 }), windowArb, fc.integer({ min: -9, max: 9 }), (pairs, window, rate) => {
        const a = slope(pairs.map(([left]) => left), window);
        const b = slope(pairs.map(([, right]) => right), window);
        near(slope(pairs.map(([left, right]) => rate * left + right), window), a.map((value, at) => rate * value + (b[at] as number)));
        near(slope(pairs.map((_, at) => 7 + rate * at), window), pairs.map((_, at) => (at === 0 ? 0 : rate)));
      }),
      { numRuns: 300, seed: seedOf("slope is linear") },
    );
  });
});

describe("the one derivative of the value curves", () => {
  it("counts a job from before the start at the start, and no job after the last day", () => {
    expect(sumByDay([{ at: -DAY, value: 1 }, { at: 0, value: 2 }, { at: 1, value: 4 }, { at: 2 * DAY, value: 8 }, { at: 2 * DAY + 1, value: 16 }], 0, 2)).toEqual([3, 7, 15]);
    expect(sumByDay([], 0, 0)).toEqual([0]);
  });

  it("gives the daily change, which has one entry less and one decimal", () => {
    // The difference of the two forms: the slope keeps the first entry and each decimal.
    expect(slope([0, 0.25, 0.5])).toEqual([0, 0.25, 0.25]);
    expect(dailyChange([0, 0.25, 0.5])).toEqual([0.3, 0.3]);
  });

  it("gives one curve, one velocity and one acceleration for a plan and for a run of the simulator with the same ends", () => {
    const draws = random(seedOf("one curve"));
    let shippedJobs = 0;
    for (let round = 0; round < 60; round += 1) {
      // Sizes in quarters of a day and values in halves, so each end and each sum is exact.
      const jobs = Array.from({ length: draws.int(1, 9) }, (_, at): SimulationJob => ({ id: `j${at}`, size: draws.int(1, 12) / 4, value: draws.int(0, 20) / 2 }));
      const window = draws.int(1, 4);
      const input: SimulationInput = { jobs, workers: draws.int(1, 3), horizonDays: 8, policy: { kind: "fifo" }, runs: 1, seed: round, worthOf: [], window, keepRuns: true };
      const { curve, runs } = simulate(input);
      const ships = runs?.[0]?.ships ?? {};
      const shipped = jobs.flatMap((job) => {
        const day = ships[job.id];
        return day === null || day === undefined ? [] : [{ at: day * DAY, value: job.value ?? 0 }];
      });
      shippedJobs += shipped.length;
      const plan = planValue({ shipped, start: 0, days: 8 });
      expect(curve.value.map((band) => band.p50)).toEqual(plan.value);
      expect(curve.velocity.map((band) => band.p50)).toEqual(slope(plan.value, window));
      expect(curve.acceleration.map((band) => band.p50)).toEqual(slope(slope(plan.value, window), window));
      // With a window of one day, the simulator gives the numbers of the plan.
      const daily = simulate({ ...input, window: 1 }).curve;
      expect(daily.velocity.slice(1).map((band) => band.p50)).toEqual(plan.velocity);
      // Day 0 has the velocity 0 in the simulator. A plan has no velocity for day 0, so its acceleration starts one day later.
      expect(daily.acceleration.slice(2).map((band) => band.p50)).toEqual(plan.acceleration);
    }
    expect(shippedJobs).toBeGreaterThan(100);
  });
});
