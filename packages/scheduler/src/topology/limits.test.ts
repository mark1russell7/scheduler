import { seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ciSpend, ciWorkers, memoryWorkers, mergeUps, pairCost, pairMergeUpsPerHour, poolWorkers, prCiDollars, startsWorkers, workerLimits, type CiBudget } from "./index.ts";

describe("the limits of the workers", () => {
  it("gives N_ci of a worked example: 0.97 workers with no pairs, and 1.43 to 1.57 with a pair share of 0.35", () => {
    const budget = (scaled: number, pairShare: number): CiBudget => ({ day: 1, fixed: 0, scaled, workers: 6, pairShare });
    expect(ciWorkers(budget(6.17, 0))).toBeCloseTo(0.972, 3);
    expect(ciWorkers(budget(6.17, 0.35))).toBeCloseTo(1.43, 2);
    expect(ciWorkers(budget(5.53, 0.35))).toBeCloseTo(1.572, 3);
    expect(ciWorkers({ ...budget(6, 0), fixed: 2 })).toBe(0);
    expect(ciWorkers(budget(0, 0))).toBe(Number.POSITIVE_INFINITY);
    expect(() => ciWorkers({ ...budget(6, 0.2), workers: 1 })).toThrow(RangeError);
  });

  it("gives a CI spend at N_ci equal to the target of a day", async () => {
    await fc.assert(
      fc.property(
        fc.double({ min: 0.1, max: 20, noNaN: true }),
        fc.double({ min: 0, max: 5, noNaN: true }),
        fc.double({ min: 0.5, max: 30, noNaN: true }),
        fc.integer({ min: 2, max: 12 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (day, fixed, scaled, workers, pairShare) => {
          const budget: CiBudget = { day: day + fixed, fixed, scaled, workers, pairShare };
          const count = ciWorkers(budget);
          expect(Math.abs(ciSpend(count, budget) - budget.day)).toBeLessThanOrEqual(1e-9 * Math.max(1, budget.day));
        },
      ),
      { numRuns: 300, seed: seedOf("topology ci workers") },
    );
  });

  it("gives N_starts of 4 to 9 and N_mem of 6 to 7 for a worked example", () => {
    expect(startsWorkers({ cap: 900, base: 210, perSession: 95 }, 3)).toBe(4);
    expect(startsWorkers({ cap: 900, base: 210, perSession: 54.5 }, 3)).toBe(9);
    expect(memoryWorkers({ live: 9, free: 3_229, floor: 2_048, perSession: 1_959 }, 3)).toBe(6);
    expect(memoryWorkers({ live: 9, free: 5_630, floor: 2_048, perSession: 1_959 }, 3)).toBe(7);
  });

  it("gives N_pool from the week and from the five-hour window of each account", () => {
    expect(poolWorkers({ week: 1_680, workerHour: 1 })).toBe(10);
    expect(poolWorkers({ week: 1_680, workerHour: 1, accounts: [{ window: 20, share: 0.5 }, { window: 100, share: 0.5 }] })).toBe(8);
  });

  it("gives the minimum of the limits and the first limit, with a tie to the first name", () => {
    expect(workerLimits(24, 3, { nonWorkers: 3 })).toMatchObject({ demand: 8, workers: 8, first: "demand" });
    const limits = workerLimits(24, 3, { nonWorkers: 3, ci: { day: 1, fixed: 0, scaled: 6, workers: 6, pairShare: 0 }, starts: { cap: 900, base: 210, perSession: 95 } });
    expect(limits).toMatchObject({ ci: 1, starts: 4, workers: 1, first: "ci" });
    expect(workerLimits(3, 3, { nonWorkers: 0, pool: { week: 168, workerHour: 1 } })).toMatchObject({ workers: 1, first: "demand" });
    expect(workerLimits(30, 1, { nonWorkers: 9, starts: { cap: 900, base: 890, perSession: 50 } })).toMatchObject({ starts: -9, workers: 0, first: "starts" });
  });
});

describe("the coordination terms", () => {
  const law = { base: 0.318, perSharing: 0.532, overlap: 0.151 };
  const load = { prsPerHour: 0.5, openHours: 0.35 };

  it("gives the merge-ups, the pair law, the pair cost and the CI dollars of a pull request", () => {
    expect(mergeUps(1.77, law)).toBeCloseTo(0.318 + 0.532 * 1.77, 12);
    expect(pairMergeUpsPerHour(1, law, load)).toBe(0);
    expect(pairMergeUpsPerHour(3, law, load)).toBeCloseTo(0.532 * 0.151 * 0.5 * 0.35 * 6, 12);
    const cost = pairCost(law, load, { dollars: 0.04, tokens: 1_000 });
    expect(cost.dollars / cost.tokens).toBeCloseTo(0.04 / 1_000, 12);
    // Each pair adds the merge-ups of two sessions: M_x(k) − M_x(k − 1) = 2·(k − 1)·b1·p·λ_s·c_s.
    expect(cost.tokens).toBeCloseTo(((pairMergeUpsPerHour(2, law, load) - pairMergeUpsPerHour(1, law, load)) / 1) * 1_000, 9);
    expect(prCiDollars(1, { firstRuns: 2, runMinutes: 10, dollarsPerMinute: 0.006 })).toBeCloseTo(0.18, 12);
    expect(() => mergeUps(1, { ...law, overlap: 2 })).toThrow(RangeError);
  });
});
