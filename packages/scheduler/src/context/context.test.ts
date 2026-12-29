/**
 * The tests of the context plan. The reference values are synthetic terms of a cost model: a live session with a growth of
 * 1,388 tokens a call and a cycle from 105k to 217k tokens, and a fresh worker with a growth of 2,125 tokens a call.
 */
import { seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  affinityOrder,
  contextPlan,
  contextPlanByUnit,
  continueGain,
  continueThreshold,
  cycleCost,
  episodeCost,
  fileOverlap,
  forkGain,
  forkThreshold,
  freshClosedForm,
  parentPlans,
  type ContextPlanInput,
  type ContextWeights,
  type EpisodeTerms,
} from "./index.ts";

const PRICE: ContextWeights = { read: 0.05, write: 1.25, output: 5 };
const PRICE_LONG: ContextWeights = { read: 0.05, write: 2, output: 5 };
const EQUAL: ContextWeights = { read: 1, write: 1, output: 1 };
const UNITS = { price: PRICE, priceLong: PRICE_LONG, equal: EQUAL } as const;

const live: EpisodeTerms = { growth: 1388, output: 618, compaction: { max: 217_000, after: 105_000 } };
const worker: EpisodeTerms = { growth: 2125, output: 793, compaction: live.compaction };
const workerHead: EpisodeTerms = { growth: { head: 4600, headCalls: 10, tail: 2125 }, output: 793, compaction: live.compaction };

/** This function gives the cost of `calls` mean calls of the cycle of the live session. */
const meanCalls = (calls: number, weights: ContextWeights): number => calls * cycleCost(live, weights).cost;

describe("the compaction cycle", () => {
  it.each([
    ["price", 14_367.1],
    ["priceLong", 16_384.0375],
    ["equal", 161_618],
  ] as const)("gives the mean call of the cycle in the unit %s", (unit, cost) => {
    const cycle = cycleCost(live, UNITS[unit]);
    expect(cycle.cost).toBeCloseTo(cost, 6);
    expect(cycle.write).toBeCloseTo(2689.25, 9);
    expect(cycle.context).toBe(161_000);
    expect(cycle.calls).toBeCloseTo(80.6916, 3);
  });

  it("refuses a maximum context that is not more than the context after a compaction", () => {
    expect(() => cycleCost({ ...live, compaction: { max: 100, after: 100 } }, PRICE)).toThrow(RangeError);
  });
});

describe("the episode model", () => {
  it.each([
    ["price", 12_761.037_037, -0.004_527_395_9],
    ["priceLong", 13_789.185_185, -0.006_414_262_6],
    ["equal", 161_138, -0.000_120_283_6],
  ] as const)("gives the first 81 calls from the context after a compaction, and a long episode near the cycle, in the unit %s", (unit, first, error) => {
    const weights = UNITS[unit];
    expect(episodeCost(81, { context: 105_000, cached: 1 }, live, weights) / 81).toBeCloseTo(first, 5);
    const long = episodeCost(2000, { context: 105_000, cached: 1 }, live, weights) / meanCalls(2000, weights) - 1;
    expect(long).toBeCloseTo(error, 9);
    expect(Math.abs(long)).toBeLessThan(0.01);
  });

  it.each([
    ["fresh worker at 60k", { context: 60_000, cached: 0.34 }, worker, { price: 0.873_845_452_457_350_5, priceLong: 0.920_728_483_440_055_8, equal: 0.566_802_583_870_608_4 }],
    ["fresh worker at 25k", { context: 25_000, cached: 0.34 }, worker, { price: 0.687_725_776_252_688_4, priceLong: 0.722_273_127_121_443_8, equal: 0.350_242_547_241_025_16 }],
    ["clear with a cached prefix", { context: 60_000, cached: 55 / 60 }, live, { price: 0.619_914_944_560_836_8, priceLong: 0.612_649_964_943_012_5, equal: 0.499_597_817_074_830_75 }],
    ["fork of a parent of 60k", { context: 65_000, cached: 60 / 65 }, worker, { price: 0.794_915_118_569_509_5, priceLong: 0.798_719_485_352_740_5, equal: 0.597_739_731_960_549 }],
  ] as const)("gives the reference ratio of a %s over 30 mean calls", (_name, start, terms, ratios) => {
    for (const [unit, ratio] of Object.entries(ratios)) {
      const weights = UNITS[unit as keyof typeof UNITS];
      expect(episodeCost(30, start, terms, weights) / meanCalls(30, weights)).toBeCloseTo(ratio, 9);
    }
  });

  it("gives the head profile of a fresh worker in the unit with equal weights", () => {
    expect(episodeCost(30, { context: 60_000, cached: 0.34 }, workerHead, EQUAL) / meanCalls(30, EQUAL)).toBeCloseTo(0.691_866_005_024_192_8, 9);
  });

  it.each([
    [105_000, { price: 0.762_602_056_086_475_2, priceLong: 0.730_142_371_805_484_6, equal: 0.778_032_149_884_295 }],
    [161_000, { price: 0.957_491_769_389_786_3, priceLong: 0.901_040_418_150_898_5, equal: 1.124_528_208_491_628_4 }],
    [210_000, { price: 1.142_341_878_319_215_4, priceLong: 1.223_351_692_157_687_2, equal: 0.933_430_682_225_989_7 }],
  ] as const)("gives a continue from the context %i with compaction events within 0.5%% of the phase table", (context, ratios) => {
    for (const [unit, ratio] of Object.entries(ratios)) {
      const weights = UNITS[unit as keyof typeof UNITS];
      const value = episodeCost(30, { context, cached: 1 }, live, weights, "event") / meanCalls(30, weights);
      expect(Math.abs(value / ratio - 1)).toBeLessThan(0.005);
    }
  });

  it("charges a fraction of a call as that fraction of the next call", () => {
    const start = { context: 60_000, cached: 0.5 };
    const ten = episodeCost(10, start, worker, PRICE);
    const eleven = episodeCost(11, start, worker, PRICE);
    expect(episodeCost(10.25, start, worker, PRICE)).toBeCloseTo(ten + 0.25 * (eleven - ten), 6);
  });

  it("gives the mean call of the cycle from a start at the maximum context", () => {
    expect(episodeCost(7, { context: 300_000, cached: 0 }, live, PRICE)).toBeCloseTo(meanCalls(7, PRICE), 6);
  });

  it("refuses a count of calls or a share that is not in its range", () => {
    expect(() => episodeCost(-1, { context: 1, cached: 1 }, live, PRICE)).toThrow(RangeError);
    expect(() => episodeCost(Number.NaN, { context: 1, cached: 1 }, live, PRICE)).toThrow(RangeError);
    expect(() => episodeCost(1, { context: 1, cached: 1.5 }, live, PRICE)).toThrow(RangeError);
    expect(() => episodeCost(2_000_000, { context: 1, cached: 1 }, live, PRICE)).toThrow(RangeError);
    expect(() => episodeCost(1, { context: 1, cached: 1 }, live, { ...PRICE, read: -1 })).toThrow(RangeError);
    expect(() => episodeCost(1, { context: 1, cached: 1 }, live, PRICE, "other" as "cycle")).toThrow(RangeError);
  });

  it("does not lower the cost of a fresh worker for a larger start or more calls, before the first compaction", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 1_000, max: 80_000 }),
        fc.integer({ min: 0, max: 20_000 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.constantFrom(PRICE, PRICE_LONG, EQUAL),
        (calls, context, more, cached, weights) => {
          const small = episodeCost(calls, { context, cached }, worker, weights);
          expect(episodeCost(calls, { context: context + more, cached }, worker, weights)).toBeGreaterThanOrEqual(small - 1e-6);
          expect(episodeCost(calls + 1, { context, cached }, worker, weights)).toBeGreaterThan(small);
        },
      ),
      { numRuns: 300, seed: seedOf("context episode monotone") },
    );
  });
});

describe("the closed form of a fresh worker", () => {
  it.each([
    ["price", PRICE, 40_117.9, -4745.85, [10.321_580_091_142_451, 82.012_066_967_681_08]],
    ["priceLong", PRICE_LONG, 67_800.9625, -5169.0375, [16.394_084_311_630_298, 83.905_445_100_134_37]],
  ] as const)("gives the terms and the roots in the unit %s", (_unit, weights, first, second, roots) => {
    const form = freshClosedForm({ context: 60_000, cached: 0.34, terms: worker }, live, weights);
    expect(form.first).toBeCloseTo(first, 6);
    expect(form.second).toBeCloseTo(second, 6);
    expect(form.quadratic).toBeCloseTo(53.125, 9);
    expect(form.roots[0]).toBeCloseTo(roots[0], 9);
    expect(form.roots[1]).toBeCloseTo(roots[1], 9);
  });

  it("agrees with the episode model before the first compaction of the worker", () => {
    const fresh = { context: 60_000, cached: 0.34, terms: worker };
    const form = freshClosedForm(fresh, live, PRICE);
    for (const calls of [1, 2, 10, 30, 74]) {
      const exact = episodeCost(calls, fresh, worker, PRICE) - meanCalls(calls, PRICE);
      const closed = form.first + form.second * (calls - 1) + form.quadratic * (calls - 1) * (calls - 2);
      expect(closed).toBeCloseTo(exact, 4);
    }
  });

  it("holds up to the first compaction of the worker, and flags each root past that count", () => {
    const fresh = { context: 60_000, cached: 0.34, terms: worker };
    const form = freshClosedForm(fresh, live, PRICE);
    // Call 74 has the context 60,000 + 73 · 2,125 = 215,125. Call 75 has 217,250, at the maximum of 217,000 or more.
    expect(form.validUpTo).toBe(74);
    const delta = (calls: number): number => episodeCost(calls, fresh, worker, PRICE) - meanCalls(calls, PRICE);
    const closed = (calls: number): number => form.first + form.second * (calls - 1) + form.quadratic * (calls - 1) * (calls - 2);
    expect(closed(form.validUpTo)).toBeCloseTo(delta(form.validUpTo), 4);
    expect(Math.abs(closed(form.validUpTo + 1) - delta(form.validUpTo + 1))).toBeGreaterThan(1);
    // The root at 82.0 calls is a root of the quadratic only, because the worker compacts after 74 calls.
    expect(form.roots).toHaveLength(2);
    expect(form.validRoots).toEqual([form.roots[0]]);
  });

  it("gives the edge count when the gap to the maximum is a whole number of growths", () => {
    const terms: EpisodeTerms = { growth: 1_000, output: 793, compaction: live.compaction };
    const fresh = { context: 117_000, cached: 0.34, terms };
    const form = freshClosedForm(fresh, live, PRICE);
    // Call 100 has the context 117,000 + 99 · 1,000 = 216,000. Call 101 has 217,000, at the maximum.
    expect(form.validUpTo).toBe(100);
    const delta = (calls: number): number => episodeCost(calls, fresh, terms, PRICE) - meanCalls(calls, PRICE);
    const closed = (calls: number): number => form.first + form.second * (calls - 1) + form.quadratic * (calls - 1) * (calls - 2);
    expect(closed(100)).toBeCloseTo(delta(100), 4);
    expect(Math.abs(closed(101) - delta(101))).toBeGreaterThan(1);
    expect(freshClosedForm({ ...fresh, context: 217_000 }, live, PRICE).validUpTo).toBe(0);
    expect(freshClosedForm({ ...fresh, terms: { ...terms, growth: 0 } }, live, PRICE).validUpTo).toBe(Number.POSITIVE_INFINITY);
  });

  it("gives roots at which the closed form is 0 with no loss of digits, also for a small read weight", async () => {
    await fc.assert(
      fc.property(
        fc.double({ min: 1e-9, max: 1, noNaN: true }),
        fc.double({ min: 0.5, max: 4, noNaN: true }),
        fc.integer({ min: 1_000, max: 120_000 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (read, write, context, cached) => {
          const weights = { read, write, output: 5 * read };
          const form = freshClosedForm({ context, cached, terms: worker }, live, weights);
          const closed = (calls: number): number => form.first + form.second * (calls - 1) + form.quadratic * (calls - 1) * (calls - 2);
          const scale = Math.abs(form.first) + Math.abs(form.second) + form.quadratic;
          for (const root of form.roots) expect(Math.abs(closed(root))).toBeLessThanOrEqual(1e-9 * scale * Math.max(1, root * root));
          for (const root of form.validRoots) expect(root >= 1 && root <= form.validUpTo).toBe(true);
        },
      ),
      { numRuns: 300, seed: seedOf("context closed form roots") },
    );
  });

  it("refuses a growth with a head", () => {
    expect(() => freshClosedForm({ context: 60_000, cached: 0.34, terms: workerHead }, live, PRICE)).toThrow(RangeError);
  });
});

describe("the context plan of one job", () => {
  const base: ContextPlanInput = {
    calls: 30,
    weights: PRICE,
    live,
    cacheLifeMinutes: 5,
    session: {},
    clear: { fixed: 55_000, job: 5_000 },
    fresh: { context: 60_000, cached: 0.34, terms: worker },
    fork: { parent: 60_000, job: 5_000, terms: worker },
  };

  it("gives each policy with its cost and its ratio to the warm policy, and takes the lowest cost", () => {
    const plan = contextPlan(base);
    expect(plan.warm).toBe("continue");
    expect(plan.costs.map((cost) => cost.policy)).toEqual(["continue", "clear", "fork", "fresh"]);
    expect(plan.costs[0]?.ratio).toBe(1);
    expect(plan.costs[1]?.ratio).toBeCloseTo(0.619_914_944_560_836_8, 9);
    expect(plan.choice).toBe("clear");
    const sorted = plan.costs.map((cost) => cost.cost).sort((a, b) => a - b);
    expect(plan.margin).toBeCloseTo((sorted[1] ?? 0) - (sorted[0] ?? 0), 6);
  });

  it("gives a resume after a wait longer than the cache life, with one write of the mean context", () => {
    const plan = contextPlan({ calls: 30, weights: PRICE, live, cacheLifeMinutes: 5, session: { idleMinutes: 6 } });
    expect(plan.warm).toBe("resume");
    expect(plan.choice).toBe("resume");
    expect(plan.costs[0]?.cost).toBeCloseTo((1.25 - 0.05) * 161_000 + meanCalls(30, PRICE), 6);
    expect(plan.margin).toBe(0);
  });

  it("gives a continue at a wait equal to the cache life", () => {
    expect(contextPlan({ ...base, session: { idleMinutes: 5 }, clear: undefined, fork: undefined, fresh: undefined }).warm).toBe("continue");
  });

  it("gives the resume from a known context as the episode with no cached share", () => {
    const plan = contextPlan({ ...base, session: { context: 150_000, idleMinutes: 90 }, clear: undefined, fork: undefined, fresh: undefined });
    expect(plan.costs[0]?.cost).toBeCloseTo(episodeCost(30, { context: 150_000, cached: 0 }, live, PRICE), 6);
  });

  it("keeps the warm session on a tie, because it keeps more state", () => {
    const cost = meanCalls(30, PRICE);
    const plan = contextPlan({ ...base, clear: undefined, fresh: undefined, fork: { parent: 0, job: 0, terms: live, callRatio: 0, keepWarm: cost } });
    expect(plan.costs.map((each) => each.cost)).toEqual([cost, cost]);
    expect(plan.choice).toBe("continue");
  });

  it("orders a tie as continue, resume, clear, fork, fresh", () => {
    // With a ratio of calls of 0 and no keep-warm cost, a clear, a fork and a fresh worker cost 0.
    const free = {
      clear: { fixed: 55_000, job: 5_000, callRatio: 0 },
      fork: { parent: 60_000, job: 5_000, terms: worker, callRatio: 0 },
      fresh: { context: 60_000, cached: 0.34, terms: worker, callRatio: 0 },
    };
    // With 0 calls and a known context, a continue and a resume cost 0 too.
    const idle = { ...base, ...free, calls: 0 };
    const tie = (plan: ReturnType<typeof contextPlan>): void => expect(plan.costs.every((each) => each.cost === 0)).toBe(true);
    const all = contextPlan({ ...idle, session: { context: 100_000, idleMinutes: 1 } });
    tie(all);
    expect(all.choice).toBe("continue");
    const expired = contextPlan({ ...idle, session: { context: 100_000, idleMinutes: 90 } });
    tie(expired);
    expect(expired.choice).toBe("resume");
    // With 30 calls, the warm policy costs more than 0, and the clear wins the tie of the three other policies.
    const warmCosts = contextPlan({ ...base, ...free, session: { context: 100_000, idleMinutes: 1 } });
    expect(warmCosts.costs.filter((each) => each.cost === 0).map((each) => each.policy)).toEqual(["clear", "fork", "fresh"]);
    expect(warmCosts.choice).toBe("clear");
    const cold = contextPlan({ ...idle, session: undefined, clear: undefined });
    tie(cold);
    expect(cold.choice).toBe("fork");
    expect(contextPlan({ ...idle, session: undefined, clear: undefined, fork: undefined }).choice).toBe("fresh");
  });

  it("gives a fresh worker in the window of the closed form, and a continue out of it", () => {
    const only = { ...base, clear: undefined, fork: undefined };
    expect(contextPlan({ ...only, calls: 10 }).choice).toBe("continue");
    expect(contextPlan({ ...only, calls: 11 }).choice).toBe("fresh");
    expect(contextPlan({ ...only, calls: 84 }).choice).toBe("fresh");
    expect(contextPlan({ ...only, calls: 85 }).choice).toBe("continue");
  });

  it("gives a continue when the ratio of calls of a fresh worker is high", () => {
    expect(contextPlan({ ...base, clear: undefined, fork: undefined, fresh: { context: 60_000, cached: 0.34, terms: worker, callRatio: 1.5 } }).choice).toBe("continue");
  });

  it("gives no ratio with no warm session", () => {
    const plan = contextPlan({ ...base, session: undefined });
    expect(plan.warm).toBeNull();
    expect(plan.costs.map((cost) => [cost.policy, cost.ratio])).toEqual([
      ["fork", null],
      ["fresh", null],
    ]);
  });

  it("refuses an input with no policy, or a term out of its range", () => {
    expect(() => contextPlan({ calls: 1, weights: PRICE, live, cacheLifeMinutes: 5 })).toThrow(RangeError);
    expect(() => contextPlan({ ...base, calls: -1 })).toThrow(RangeError);
    expect(() => contextPlan({ ...base, cacheLifeMinutes: Number.NaN })).toThrow(RangeError);
    expect(() => contextPlan({ ...base, session: { idleMinutes: -1 } })).toThrow(RangeError);
    expect(() => contextPlan({ ...base, clear: { fixed: 1, job: 1, cached: 2 } })).toThrow(RangeError);
    expect(() => contextPlan({ ...base, fresh: { context: 1, cached: 0.5, callRatio: -1 } })).toThrow(RangeError);
    expect(() => contextPlan({ ...base, fork: { parent: 1, job: 1, keepWarm: -1 } })).toThrow(RangeError);
  });

  it("gives the plan in each unit, and the units can disagree", () => {
    const input = { ...base, calls: 100, clear: undefined, fork: undefined };
    const { weights: _weights, ...rest } = input;
    const byUnit = contextPlanByUnit(rest, UNITS);
    expect(byUnit.plans["price"]?.choice).toBe("continue");
    expect(byUnit.plans["equal"]?.choice).toBe("fresh");
    expect(byUnit.agreed).toBe(false);
    expect(contextPlanByUnit({ ...rest, calls: 30 }, UNITS).agreed).toBe(true);
    expect(() => contextPlanByUnit(rest, {})).toThrow(RangeError);
  });

  it("takes the policy with the lowest cost for each input", async () => {
    await fc.assert(
      fc.property(
        fc.double({ min: 0, max: 400, noNaN: true }),
        fc.integer({ min: 0, max: 120 }),
        fc.option(fc.integer({ min: 20_000, max: 230_000 }), { nil: undefined }),
        fc.double({ min: 0.5, max: 2, noNaN: true }),
        fc.constantFrom(PRICE, PRICE_LONG, EQUAL),
        fc.constantFrom<"cycle" | "event">("cycle", "event"),
        (calls, idleMinutes, context, callRatio, weights, compaction) => {
          const plan = contextPlan({ ...base, calls, weights, compaction, session: { context, idleMinutes }, fresh: { context: 60_000, cached: 0.34, terms: worker, callRatio } });
          const lowest = Math.min(...plan.costs.map((cost) => cost.cost));
          expect(plan.costs.find((cost) => cost.policy === plan.choice)?.cost).toBe(lowest);
          expect(plan.margin).toBeGreaterThanOrEqual(0);
          expect(plan.warm).toBe(idleMinutes > 5 ? "resume" : "continue");
        },
      ),
      { numRuns: 300, seed: seedOf("context plan lowest cost") },
    );
  });
});

describe("the affinity term", () => {
  it("gives the overlap of two sets of files", () => {
    expect(fileOverlap(["a", "b", "c", "d"], ["c", "d", "e", "c"])).toEqual({ held: 4, needed: 3, shared: 2, heldShare: 0.5, neededShare: 2 / 3 });
    expect(fileOverlap([], [])).toEqual({ held: 0, needed: 0, shared: 0, heldShare: 0, neededShare: 0 });
  });

  it.each([
    [50, 1, 0.556],
    [50, 0.5, 0.769],
    [200, 1, 0.833],
  ])("gives the least needed share of a continue at %i calls and a spread of %f", (calls, spread, least) => {
    const weights = { read: 1, write: 40, output: 0 };
    expect(1 / continueThreshold(weights, calls, spread)).toBeCloseTo(least, 3);
    const held = 100_000;
    expect(continueGain({ weights, calls, held, needed: held * (least + 0.001), spread })).toBeGreaterThan(0);
    expect(continueGain({ weights, calls, held, needed: held * (least - 0.001), spread })).toBeLessThan(0);
  });

  it("gives an infinite threshold with no calls, and refuses a read weight of 0", () => {
    expect(continueThreshold(PRICE, 0, 0.5)).toBe(Number.POSITIVE_INFINITY);
    expect(() => continueThreshold({ ...PRICE, read: 0 }, 10, 0.5)).toThrow(RangeError);
    expect(() => continueThreshold(PRICE, 10, 1.5)).toThrow(RangeError);
    expect(() => forkThreshold(PRICE, 10, 0.5, 0)).toThrow(RangeError);
  });

  it("agrees with the sign of the gain for a continue and for a parent", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 400 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.integer({ min: 1_000, max: 200_000 }),
        fc.double({ min: 0.01, max: 1, noNaN: true }),
        fc.integer({ min: 1, max: 8 }),
        fc.constantFrom(PRICE, PRICE_LONG, EQUAL),
        (calls, spread, held, share, children, weights) => {
          const needed = held * share;
          const gain = continueGain({ weights, calls, held, needed, spread });
          const threshold = continueThreshold(weights, calls, spread);
          if (Math.abs(held / needed - threshold) > 1e-9) expect(gain > 0).toBe(held / needed < threshold);
          const parentGain = forkGain(weights, held, Array.from({ length: children }, () => ({ calls, needed })), spread);
          const parentThreshold = forkThreshold(weights, calls, spread, children);
          if (Math.abs(held / needed - parentThreshold) > 1e-9) expect(parentGain > 0).toBe(held / needed < parentThreshold);
        },
      ),
      { numRuns: 500, seed: seedOf("context affinity sign") },
    );
  });

  it("moves a job that needs the held files to the front of the first band only", () => {
    const session = { context: 100_000, files: ["a", "b", "c", "d"] };
    const candidates = [
      { id: "cold", band: 0, calls: 30, files: ["x"] },
      { id: "warm", band: 0, calls: 30, files: ["a", "b", "c"] },
      { id: "later", band: 1, calls: 30, files: ["a", "b", "c", "d"] },
    ];
    const ranks = affinityOrder(candidates, session, { weights: { read: 1, write: 40, output: 0 }, spread: 1 });
    expect(ranks.map((rank) => [rank.id, rank.moved])).toEqual([
      ["warm", true],
      ["cold", false],
      ["later", false],
    ]);
    expect(ranks[0]?.share).toBe(0.75);
    expect(ranks[0]?.needed).toBe(75_000);
    const narrow = affinityOrder(candidates, session, { weights: { read: 1, write: 40, output: 0 }, spread: 1, window: 1 });
    expect(narrow.map((rank) => rank.id)).toEqual(["cold", "warm", "later"]);
    expect(affinityOrder([], session, { weights: PRICE, spread: 1, window: 0 })).toEqual([]);
    expect(() => affinityOrder(candidates, session, { weights: PRICE, spread: 1, window: 0 })).toThrow(RangeError);
  });

  it("gives a permutation that keeps each candidate after the first run in its place", async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.record({ band: fc.integer({ min: 0, max: 2 }), calls: fc.integer({ min: 0, max: 200 }), files: fc.subarray(["a", "b", "c", "d", "e"]) }), { maxLength: 8 }),
        fc.subarray(["a", "b", "c", "d", "e"]),
        fc.integer({ min: 1, max: 8 }),
        (rows, files, window) => {
          const candidates = rows.map((row, index) => ({ ...row, id: `job-${index}` }));
          const ranks = affinityOrder(candidates, { context: 50_000, files }, { weights: PRICE, spread: 0.5, window });
          expect(ranks.map((rank) => rank.id).sort()).toEqual(candidates.map((candidate) => candidate.id).sort());
          let run = 0;
          while (run < candidates.length && run < window && candidates[run]?.band === candidates[0]?.band) run += 1;
          ranks.slice(run).forEach((rank, index) => expect(rank.place).toBe(run + index));
          for (let i = 1; i < run; i += 1) expect((ranks[i - 1]?.gain ?? 0) >= (ranks[i]?.gain ?? 0)).toBe(true);
        },
      ),
      { numRuns: 300, seed: seedOf("context affinity order") },
    );
  });
});

describe("the rule of a parent session", () => {
  const weights = { read: 1, write: 40, output: 0 };

  it("groups the jobs that share files and gives a parent to a group with a gain", () => {
    const plans = parentPlans(
      [
        { id: "p1", calls: 20, files: ["design", "api", "p1"] },
        { id: "alone", calls: 20, files: ["other"] },
        { id: "p2", calls: 20, files: ["design", "api", "p2"] },
        { id: "p3", calls: 20, files: ["api", "p3"] },
      ],
      { weights, spread: 1, fileTokens: 10_000 },
    );
    expect(plans).toHaveLength(1);
    const [plan] = plans;
    expect(plan?.jobs).toEqual(["p1", "p2", "p3"]);
    expect(plan?.files).toEqual(["design", "api"]);
    expect(plan?.context).toBe(20_000);
    expect(plan?.gain).toBeCloseTo(forkGain(weights, 20_000, [{ calls: 20, needed: 20_000 }, { calls: 20, needed: 20_000 }, { calls: 20, needed: 10_000 }], 1), 9);
    expect(plan?.decision).toBe(plan !== undefined && plan.gain > 0 ? "parent" : "no gain");
  });

  it("gives no parent over the budget, and no parent with no gain", () => {
    const jobs = [
      { id: "a", calls: 20, files: ["shared"] },
      { id: "b", calls: 20, files: ["shared"] },
    ];
    expect(parentPlans(jobs, { weights, spread: 1, fileTokens: 50_000, budget: 40_000 })[0]?.decision).toBe("over budget");
    expect(parentPlans(jobs, { weights, spread: 1, fileTokens: 30_000, budget: 40_000 })[0]?.decision).toBe("parent");
    expect(parentPlans([...jobs.map((job) => ({ ...job, calls: 10_000 }))], { weights, spread: 0, fileTokens: 30_000 })[0]?.decision).toBe("no gain");
  });

  it("uses the tokens of each named file and the least count of shared files", () => {
    const jobs = [
      { id: "a", calls: 10, files: ["x", "y"] },
      { id: "b", calls: 10, files: ["x", "y"] },
      { id: "c", calls: 10, files: ["x"] },
    ];
    const plans = parentPlans(jobs, { weights, spread: 1, fileTokens: 1_000, tokens: { x: 5_000 }, minShared: 2 });
    expect(plans.map((plan) => [plan.jobs, plan.context])).toEqual([[["a", "b"], 6_000]]);
  });

  it("refuses two jobs with one id, and a term out of its range", () => {
    expect(() => parentPlans([{ id: "a", calls: 1, files: [] }, { id: "a", calls: 1, files: [] }], { weights, spread: 1, fileTokens: 1 })).toThrow(RangeError);
    expect(() => parentPlans([], { weights, spread: 1, fileTokens: 1, minShared: 0 })).toThrow(RangeError);
    expect(() => parentPlans([], { weights, spread: 2, fileTokens: 1 })).toThrow(RangeError);
  });
});
