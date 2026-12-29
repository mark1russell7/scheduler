import { seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { forwardCase } from "../test/forward-inputs.ts";
import { forwardRun } from "./forward.ts";
import type { ShippedValue } from "./curve.ts";
import { dailyChange, planValue, valueCurve } from "./plan-value.ts";

const DAY = 86_400_000;
const START = Date.parse("2099-01-05T12:00:00Z");

const shippedArb: fc.Arbitrary<ShippedValue[]> = fc.array(fc.record({ at: fc.integer({ min: START - DAY, max: START + 12 * DAY }), value: fc.integer({ min: 0, max: 40 }).map((n) => n / 2) }), { maxLength: 20 });

describe("the value curve of a plan", () => {
  it("adds the value of each job at the end of the day that it ends in", () => {
    const shipped = [{ at: START, value: 1 }, { at: START + 1, value: 2 }, { at: START + DAY, value: 0.25 }, { at: START + 2 * DAY + 1, value: 4 }, { at: START + 9 * DAY, value: 50 }];
    const curve = valueCurve(shipped, START, 4);
    expect(curve).toEqual([1, 3.3, 3.3, 7.3, 7.3]);
    expect(planValue({ shipped, start: START, days: 4 })).toEqual({ value: curve, velocity: [2.3, 0, 4, 0], acceleration: [-2.3, 4, -4] });
  });

  it("gives a curve of zeros for a plan with no job, and one value for 0 days", () => {
    expect(planValue({ shipped: [], start: START, days: 2 })).toEqual({ value: [0, 0, 0], velocity: [0, 0], acceleration: [0] });
    expect(planValue({ shipped: [{ at: START, value: 3 }], start: START, days: 0 })).toEqual({ value: [3], velocity: [], acceleration: [] });
  });

  it("gives no negative zero, because JSON has none", () => {
    expect(Object.is(dailyChange([0.04, 0])[0], 0)).toBe(true);
  });

  it("refuses a number that is not good", () => {
    expect(() => valueCurve([], Number.NaN, 1)).toThrow(new RangeError("The start of a value curve needs a finite number."));
    for (const days of [-1, 1.5, Number.NaN, 36_501]) expect(() => valueCurve([], START, days)).toThrow(new RangeError("The days of a value curve need a whole number from 0 to 36500."));
    expect(valueCurve([], START, 36_500)).toHaveLength(36_501);
    for (const bad of [{ at: Infinity, value: 1 }, { at: START, value: Number.NaN }]) expect(() => valueCurve([bad], START, 1)).toThrow(new RangeError("Each job of a value curve needs a finite end and a finite value."));
  });

  it("agrees with the sum of the jobs that end by each day, and its changes add up to it", async () => {
    await fc.assert(
      fc.property(shippedArb, fc.integer({ min: 0, max: 10 }), (shipped, days) => {
        const { value, velocity, acceleration } = planValue({ shipped, start: START, days });
        expect(value).toEqual(Array.from({ length: days + 1 }, (_, day) => shipped.filter((job) => job.at <= START + day * DAY).reduce((sum, job) => sum + job.value, 0)));
        expect(velocity).toHaveLength(days);
        expect(acceleration).toHaveLength(Math.max(0, days - 1));
        expect((value[0] ?? 0) + velocity.reduce((sum, change) => sum + change, 0)).toBeCloseTo(value[days] ?? 0, 6);
        // No value is negative, so the curve does not go down.
        expect(velocity.every((change) => change >= 0)).toBe(true);
      }),
      { numRuns: 300, seed: seedOf("plan value sum") },
    );
  });

  it("reads the ends of the picks of a forward run", () => {
    let picks = 0;
    for (let index = 0; index < 20; index += 1) {
      const run = forwardRun(forwardCase(index));
      const shipped = run.picks.map((pick) => ({ at: pick.end, value: 1 }));
      expect(planValue({ shipped, start: START, days: 60 }).value.at(-1)).toBe(run.picks.length);
      picks += run.picks.length;
    }
    expect(picks).toBeGreaterThan(50);
  });
});
