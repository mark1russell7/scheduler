/**
 * The acceptance tests of the topology cost model on the synthetic fixture with no variance.
 *
 * - The closed forms: the cost of each preset equals the formula of its topology within 0.1%, and the closed form of a fresh worker holds.
 * - The pair law: the merge-ups between sessions, over `k(k − 1)`, are constant within 1% for 2 to 10 sessions.
 * - Determinism: the same seed gives the same output bytes and the same hashes.
 * - Monotonic relations, the rule of the context choice, and the episode model of a long session.
 */
import { canonicalHash, seedOf } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { episodeCost as contextEpisodeCost } from "../context/index.ts";
import { CALLS, CONTEXT, METER, NO_VARIANCE, PRICE_1H, PRICE_5M, UNITS } from "../../test/topology-fixture.ts";
import {
  COST_PARTS,
  checkTopologyRecord,
  clearCost,
  compactionCycle,
  contextChoice,
  continueCost,
  countPairMergeUps,
  episodeCalls,
  episodeCost,
  forkCost,
  freshClosedForm,
  freshCost,
  freshDelta,
  keepWarmCall,
  pairMergeUpsPerHour,
  simulateTopologies,
  type ContextTerms,
  type GrowthTerms,
  type TokenWeights,
  type TopologyInput,
  type TopologyRow,
} from "./index.ts";

/** This function gives the relative error of a value against a reference. */
const relative = (value: number, reference: number): number => (value - reference) / reference;

/** This function gives the sum of a list. */
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** The start of a fresh worker of the fixture. */
const WORKER_START = { context: CONTEXT.worker.start, cached: CONTEXT.worker.cached };

/** This function sums the calls of an episode one by one, with no closed form. */
const byCalls = (calls: number, start: { context: number; cached: number }, growth: GrowthTerms, weights: TokenWeights): number => sum(episodeCalls(calls, start, growth, CONTEXT.cap, weights));

it("gives the same total as the episode cost of the entry /context, for each start, growth, head and cap", async () => {
  await fc.assert(
    fc.property(
      fc.double({ min: 0, max: 400, noNaN: true }),
      fc.record({ context: fc.integer({ min: 0, max: 250_000 }), cached: fc.double({ min: 0, max: 1, noNaN: true }) }),
      fc.record({ growth: fc.integer({ min: 1, max: 9_000 }), output: fc.integer({ min: 0, max: 2_000 }) }),
      fc.option(fc.record({ calls: fc.integer({ min: 0, max: 60 }), growth: fc.integer({ min: 1, max: 9_000 }) }), { nil: undefined }),
      fc.record({ post: fc.integer({ min: 0, max: 100_000 }), cap: fc.integer({ min: 100_001, max: 220_000 }), expiry: fc.integer({ min: 0, max: 500 }) }),
      fc.constantFrom(PRICE_5M, PRICE_1H, METER),
      (calls, start, live, head, cap, weights) => {
        const growth = head === undefined ? live.growth : { head: head.growth, headCalls: head.calls, tail: live.growth };
        const reference = contextEpisodeCost(calls, start, { growth, output: live.output, compaction: { max: cap.cap, after: cap.post, expiry: cap.expiry } }, weights);
        const total = episodeCost(calls, start, { ...live, head }, cap, weights).cost.total;
        expect(Math.abs(total - reference)).toBeLessThanOrEqual(1e-9 * Math.max(1, reference));
      },
    ),
    { seed: seedOf("topology-episode-parity"), numRuns: 500 },
  );
});

describe("the episode model of a long live session", () => {
  const cycleOf = (weights: TokenWeights): number => compactionCycle(CONTEXT.live, CONTEXT.cap, weights).call.total;
  const longFrom = (calls: number, weights: TokenWeights): number => episodeCost(calls, { context: CONTEXT.cap.post, cached: 1 }, CONTEXT.live, CONTEXT.cap, weights).cost.total;

  it("gives the cycle cost c_cyc within 0.5% of the measured cost of a call: 14.4k and 16.4k price units", () => {
    const cycle = compactionCycle(CONTEXT.live, CONTEXT.cap, PRICE_5M);
    expect(cycle.meanContext).toBe(161_000);
    expect(cycle.write).toBeCloseTo(2_689.25, 6);
    expect(Math.abs(relative(cycleOf(PRICE_5M), 14_400))).toBeLessThan(0.005);
    expect(Math.abs(relative(cycleOf(PRICE_1H), 16_400))).toBeLessThan(0.005);
    expect(cycleOf(PRICE_5M)).toBeCloseTo(14_367.1, 0);
    expect(cycleOf(PRICE_1H)).toBeCloseTo(16_384.0, 0);
    expect(cycleOf(METER)).toBeCloseTo(161_618, 6);
  });

  it("costs n·c_cyc within 1% at 2,000 calls from the context after a compaction, with the errors of the reference", () => {
    const cases: [TokenWeights, number][] = [
      [PRICE_5M, -0.0045],
      [PRICE_1H, -0.0064],
      [METER, -0.00012],
    ];
    for (const [weights, reference] of cases) {
      const error = relative(longFrom(2_000, weights), 2_000 * cycleOf(weights));
      expect(Math.abs(error)).toBeLessThan(0.01);
      expect(error).toBeCloseTo(reference, 4);
    }
  });

  it("holds the 1% from 906, 1,283 and 80 calls, because the first compaction write comes at call 81", () => {
    const from = (weights: TokenWeights): number => {
      let first = 0;
      for (let calls = 2_000; calls >= 1; calls -= 1) {
        if (Math.abs(relative(longFrom(calls, weights), calls * cycleOf(weights))) > 0.01) break;
        first = calls;
      }
      return first;
    };
    expect(from(PRICE_5M)).toBe(906);
    expect(from(PRICE_1H)).toBe(1_283);
    expect(from(METER)).toBe(80);
    const first = (weights: TokenWeights): number => longFrom(81, weights) / 81;
    expect(first(PRICE_5M)).toBeCloseTo(12_761, 0);
    expect(first(PRICE_1H)).toBeCloseTo(13_789, 0);
    expect(first(METER)).toBeCloseTo(161_138, 0);
    expect(episodeCost(2_000, { context: CONTEXT.cap.post, cached: 1 }, CONTEXT.live, CONTEXT.cap, PRICE_5M).beforeCap).toBe(81);
  });

  it("equals the sum of its calls one by one, also with a head, and its parts add up to the total", async () => {
    const growthArb = fc.record({ growth: fc.integer({ min: 200, max: 6_000 }), output: fc.integer({ min: 0, max: 2_000 }) });
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 400 }),
        fc.integer({ min: 0, max: 230_000 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        growthArb,
        fc.option(fc.record({ calls: fc.integer({ min: 0, max: 20 }), growth: fc.integer({ min: 200, max: 8_000 }) }), { nil: undefined }),
        fc.constantFrom(PRICE_5M, PRICE_1H, METER),
        (calls, context, cached, growth, head, weights) => {
          const terms: GrowthTerms = head === undefined ? growth : { ...growth, head };
          const cost = episodeCost(calls, { context, cached }, terms, CONTEXT.cap, weights).cost;
          const reference = byCalls(calls, { context, cached }, terms, weights);
          expect(Math.abs(cost.total - reference)).toBeLessThanOrEqual(1e-9 * Math.max(1, reference));
          expect(Math.abs(sum(COST_PARTS.map((key) => cost[key])) - cost.total)).toBeLessThanOrEqual(1e-9 * Math.max(1, cost.total));
        },
      ),
      { numRuns: 400, seed: seedOf("topology episode by calls") },
    );
  });

  it("gives a fraction of a call that fraction of the next call", () => {
    const start = { context: 60_000, cached: 0.34 };
    const at = (calls: number): number => episodeCost(calls, start, CONTEXT.worker, CONTEXT.cap, PRICE_5M).cost.total;
    expect(at(30.25)).toBeCloseTo(at(30) + 0.25 * (at(31) - at(30)), 6);
  });
});

describe("the closed forms on the fixture with no variance", () => {
  it("gives S', d, the curvature and the roots of a fresh worker against continue", () => {
    const low = freshClosedForm(CONTEXT, PRICE_5M);
    expect(low.startExcess).toBeCloseTo(40_118, 0);
    expect(low.secondCall).toBeCloseTo(-4_745.9, 1);
    expect(low.curvature).toBeCloseTo(53.125, 9);
    expect(low.roots.map((root) => Math.round(root * 10) / 10)).toEqual([10.3, 82.0]);
    expect(low.validUpTo).toBe(74);
    const high = freshClosedForm(CONTEXT, PRICE_1H);
    expect(high.startExcess).toBeCloseTo(67_801, 0);
    expect(high.secondCall).toBeCloseTo(-5_169.0, 1);
    expect(high.roots.map((root) => Math.round(root * 10) / 10)).toEqual([16.4, 83.9]);
    expect(() => freshClosedForm({ ...CONTEXT, worker: { ...CONTEXT.worker, head: { calls: 10, growth: 4_600 } } }, PRICE_5M)).toThrow(RangeError);
  });

  it("gives Δ(n) = C_fresh(n) − C_live(n) for each n before the first compaction of the worker", () => {
    for (const weights of [PRICE_5M, PRICE_1H, METER]) {
      const form = freshClosedForm(CONTEXT, weights);
      for (let calls = 1; calls <= form.validUpTo; calls += 1) {
        const delta = freshCost(calls, CONTEXT, weights).total - continueCost(calls, CONTEXT, weights).total;
        expect(Math.abs(freshDelta(calls, form) - delta)).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(delta)));
      }
    }
  });

  it("gives roots at which Δ(n) is 0, for each set of weights", async () => {
    await fc.assert(
      fc.property(fc.double({ min: 1e-9, max: 1, noNaN: true }), fc.double({ min: 1, max: 3, noNaN: true }), fc.double({ min: 0, max: 10, noNaN: true }), (read, write, output) => {
        const form = freshClosedForm(CONTEXT, { read, write, output });
        const scale = Math.abs(form.startExcess) + Math.abs(form.secondCall) + form.curvature;
        for (const root of form.roots) expect(Math.abs(freshDelta(root, form))).toBeLessThanOrEqual(1e-9 * scale * Math.max(1, root * root));
      }),
      { numRuns: 300, seed: seedOf("topology closed form roots") },
    );
  });

  it("gives the windows of the exact sum: a fresh worker at 60k is cheaper from 11 to 84 calls and from 17 to 82 calls, and at each length in meter tokens", () => {
    const window = (weights: TokenWeights): [number, number] | null => {
      const cheaper = Array.from({ length: 300 }, (_, index) => index + 1).filter((calls) => freshCost(calls, CONTEXT, weights).total < continueCost(calls, CONTEXT, weights).total);
      return cheaper.length === 0 ? null : [cheaper[0] ?? 0, cheaper.at(-1) ?? 0];
    };
    expect(window(PRICE_5M)).toEqual([11, 84]);
    expect(window(PRICE_1H)).toEqual([17, 82]);
    expect(window(METER)).toEqual([1, 300]);
  });

  it("gives the cost of each preset within 0.1% of the formula of its topology", () => {
    const result = simulateTopologies(NO_VARIANCE);
    const row = (id: string): TopologyRow => result.rows.find((each) => each.policy === id) as TopologyRow;
    const items = NO_VARIANCE.items.map((item) => CALLS[item.size] ?? 0);
    const classFactor = (size: string): number => {
      const terms = NO_VARIANCE.classes?.[size];
      return (terms?.weight ?? 1) + (terms?.escalation ?? 0) * (terms?.nextWeight ?? 1);
    };
    // The hours of the run: one worker by the CI limit, 1/v + t0 for each item, 9 items.
    expect(row("T4").workers).toMatchObject({ count: 1, first: "ci" });
    const hours = 9 * (1 + 0.05);
    for (const id of ["T2", "T4", "T6", "T8"]) expect(row(id).finishHours?.p50).toBeCloseTo(hours, 9);
    const parents = NO_VARIANCE.parents ?? { callsPerHour: 0 };
    for (const [unit, weights] of Object.entries(UNITS)) {
      const cycle = compactionCycle(CONTEXT.live, CONTEXT.cap, weights).call.total;
      const fresh = sum(items.map((calls) => byCalls(calls, WORKER_START, CONTEXT.worker, weights)));
      const clear = sum(items.map((calls) => byCalls(calls, { context: 60_000, cached: 55_000 / 60_000 }, CONTEXT.live, weights)));
      const fork = sum(items.map((calls) => byCalls(calls, { context: 65_000, cached: 60_000 / 65_000 }, CONTEXT.worker, weights)));
      const live = sum(items) * cycle;
      const results = 9 * (parents.resultTokens ?? 0) * weights.write;
      const formula: Record<string, number> = {
        T1: live,
        // Three initiative keys: one, two and the item with no initiative. Each parent makes 6 calls an hour.
        T2: 3 * hours * parents.callsPerHour * cycle + fresh + results,
        T3: live,
        T4: fresh,
        T5: sum(NO_VARIANCE.items.map((item) => byCalls(CALLS[item.size] ?? 0, WORKER_START, CONTEXT.worker, weights) * classFactor(item.size))),
        T6: 1 * hours * parents.callsPerHour * cycle + fresh + results,
        T7: clear,
        T8: fork + 1 * hours * 12 * keepWarmCall(60_000, 50, weights),
        T9: live,
      };
      for (const [id, expected] of Object.entries(formula)) {
        const cost = row(id).cost[unit];
        expect(cost?.total.p10, `${id} ${unit}`).toBe(cost?.total.p90);
        expect(Math.abs(relative(cost?.total.p50 ?? 0, expected)), `${id} ${unit}`).toBeLessThan(0.001);
      }
    }
  });

  it("gives T5 the cost of T4 times m_c + e_c·m_next for each item, and T5 of one class equals T4", () => {
    const input: TopologyInput = { ...NO_VARIANCE, policies: ["T4", "T5"], classes: { small: { weight: 1, escalation: 0, nextWeight: 3 }, medium: { weight: 1, escalation: 0, nextWeight: 3 }, large: { weight: 1, escalation: 0, nextWeight: 3 } } };
    const [t4, t5] = simulateTopologies(input).rows;
    expect(t5?.cost["meter"]?.total.p50).toBeCloseTo(t4?.cost["meter"]?.total.p50 ?? 0, 6);
  });

  it("finds that one session for each repository needs four sessions and that the chain does not set the finish", () => {
    const result = simulateTopologies(NO_VARIANCE);
    const t1 = result.rows.find((row) => row.policy === "T1");
    // Four keys: alpha, beta, gamma and the item with no repository. Alpha has four items at one an hour.
    expect(t1?.sessions).toBe(4 + 3);
    expect(t1?.finishHours?.p50).toBeCloseTo(4, 9);
    expect(t1?.coordination?.mergeUps).toBeCloseTo(9 * 0.3, 9);
  });
});

describe("the pair law", () => {
  const law = { base: 0.3, perSharing: 0.5, overlap: 0.15 };
  const load = { prsPerHour: 1, openHours: 1 };

  it("gives M_x / (k(k − 1)) constant within 1% for 2 to 10 sessions on one repository", () => {
    const ratios = Array.from({ length: 9 }, (_, index) => index + 2).map((sessions) => countPairMergeUps(sessions, law, load, 100) / (sessions * (sessions - 1)));
    const closed = pairMergeUpsPerHour(2, law, load) / 2;
    for (const ratio of ratios) expect(Math.abs(relative(ratio, closed))).toBeLessThan(0.01);
    expect(Math.abs(relative(Math.max(...ratios), Math.min(...ratios)))).toBeLessThan(0.01);
    expect(countPairMergeUps(1, law, load, 100)).toBe(0);
  });

  it("gives more merge-ups for a larger b1, and more for more sessions", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 8 }), fc.double({ min: 0, max: 2, noNaN: true }), fc.double({ min: 0, max: 2, noNaN: true }), (sessions, b1, more) => {
        const low = countPairMergeUps(sessions, { ...law, perSharing: b1 }, load, 24);
        const high = countPairMergeUps(sessions, { ...law, perSharing: b1 + more }, load, 24);
        expect(high).toBeGreaterThanOrEqual(low);
        expect(countPairMergeUps(sessions + 1, { ...law, perSharing: b1 }, load, 24)).toBeGreaterThanOrEqual(low);
      }),
      { numRuns: 60, seed: seedOf("topology pair law b1") },
    );
  });
});

describe("the determinism of a run", () => {
  const varied: TopologyInput = {
    ...NO_VARIANCE,
    calls: { small: { family: "lognormal", mu: Math.log(30), sigma: 1.3 }, medium: { family: "recorded", values: [10, 40, 67, 120, 336] }, large: { family: "lognormal", mu: Math.log(142), sigma: 1.8 } },
    coldCallLaws: { fresh: { family: "lognormal", mu: 0, sigma: 0.2 } },
    speed: { ...NO_VARIANCE.speed, pace: { family: "lognormal", mu: 0, sigma: 0.3 } },
    runs: 40,
  };

  it("gives the same output bytes and the same hashes for the same seed", () => {
    for (const input of [NO_VARIANCE, varied]) {
      const first = simulateTopologies(input);
      const second = simulateTopologies(structuredClone(input));
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
      expect(first.record.input).toBe(canonicalHash(input));
      expect(first.record.output).toBe(canonicalHash(first.rows));
      expect(first.record.seeds).toHaveLength(input.runs);
      expect(checkTopologyRecord(input, first.record)).toEqual({ same: true, problems: [] });
    }
  });

  it("gives another output hash for another seed when a law has variance, and the bands hold the median", () => {
    const first = simulateTopologies(varied);
    const other = simulateTopologies({ ...varied, seed: 8 });
    expect(other.record.output).not.toBe(first.record.output);
    for (const row of first.rows) {
      for (const cost of Object.values(row.cost)) {
        expect(cost.total.p10).toBeLessThanOrEqual(cost.total.p50);
        expect(cost.total.p50).toBeLessThanOrEqual(cost.total.p90);
      }
    }
    expect(checkTopologyRecord({ ...varied, seed: 8 }, first.record).problems).toEqual(["The input does not have the hash of the record."]);
  });

  it("refuses an input with a problem", () => {
    expect(() => simulateTopologies({ ...NO_VARIANCE, policies: ["T0"] })).toThrow("The topology T0 is not a preset.");
    expect(() => simulateTopologies({ ...NO_VARIANCE, items: [...NO_VARIANCE.items, { id: "x", size: "huge" }] })).toThrow("unknown size huge");
    expect(() => simulateTopologies({ ...NO_VARIANCE, items: [{ id: "x", size: "small", deps: ["y"] }, { id: "y", size: "small", deps: ["x"] }] })).toThrow("cycle");
    expect(() => simulateTopologies({ ...NO_VARIANCE, parents: undefined })).toThrow("terms of the parents");
    expect(() => simulateTopologies({ ...NO_VARIANCE, classes: undefined })).toThrow("class terms");
  });
});

describe("the monotonic relations", () => {
  const weightsArb = fc.constantFrom(PRICE_5M, PRICE_1H, METER);

  it("gives a T4 cost that a larger start context does not lower, before the first compaction of the worker", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 150_000 }), fc.integer({ min: 0, max: 50_000 }), fc.integer({ min: 1, max: 300 }), weightsArb, (start, more, calls, weights) => {
        const at = (context: number): number => freshCost(calls, { ...CONTEXT, worker: { ...CONTEXT.worker, start: context } }, weights).total;
        const before = Math.ceil((CONTEXT.cap.cap - (start + more)) / CONTEXT.worker.growth);
        if (calls > before) return;
        expect(at(start + more)).toBeGreaterThanOrEqual(at(start) - 1e-6);
      }),
      { numRuns: 300, seed: seedOf("topology larger start") },
    );
  });

  it("gives a T4 cost that a larger cold-call ratio does not lower, at each length", async () => {
    await fc.assert(
      fc.property(fc.double({ min: 0.2, max: 3, noNaN: true }), fc.double({ min: 0, max: 2, noNaN: true }), fc.integer({ min: 0, max: 600 }), weightsArb, (kappa, more, calls, weights) => {
        const at = (ratio: number): number => freshCost(calls, { ...CONTEXT, coldCalls: { fresh: ratio } }, weights).total;
        expect(at(kappa + more)).toBeGreaterThanOrEqual(at(kappa) - 1e-6);
      }),
      { numRuns: 300, seed: seedOf("topology larger kappa") },
    );
  });

  it("gives a coordination cost of the simulator that a larger b1 does not lower", async () => {
    await fc.assert(
      fc.property(fc.double({ min: 0, max: 2, noNaN: true }), fc.double({ min: 0, max: 2, noNaN: true }), (b1, more) => {
        const at = (perSharing: number): readonly TopologyRow[] => {
          const coordination = NO_VARIANCE.coordination;
          if (coordination === undefined) throw new Error("The fixture has coordination terms.");
          return simulateTopologies({ ...NO_VARIANCE, policies: ["T3", "T9"], wip: 30, limits: { nonWorkers: 0 }, coordination: { ...coordination, law: { ...coordination.law, perSharing } }, runs: 1 }).rows;
        };
        const low = at(b1);
        const high = at(b1 + more);
        low.forEach((row, index) => {
          expect(high[index]?.coordination?.ciDollars ?? 0).toBeGreaterThanOrEqual((row.coordination?.ciDollars ?? 0) - 1e-12);
          expect(high[index]?.coordination?.mergeUps ?? 0).toBeGreaterThanOrEqual((row.coordination?.mergeUps ?? 0) - 1e-12);
        });
      }),
      { numRuns: 40, seed: seedOf("topology larger b1") },
    );
  });
});

describe("the rule of the context choice for one item", () => {
  /** The context policy of each preset of the check. */
  const presetOf = { continue: "T3", clear: "T7", fresh: "T4", fork: "T8" } as const;

  it("agrees with the cheapest preset of the simulator for one item", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 400 }),
        fc.constantFrom(PRICE_5M, PRICE_1H, METER),
        fc.integer({ min: 10_000, max: 120_000 }),
        fc.double({ min: 0.5, max: 1.5, noNaN: true }),
        (calls, weights, start, kappa) => {
          const context: ContextTerms = { ...CONTEXT, worker: { ...CONTEXT.worker, start }, coldCalls: { fresh: kappa } };
          const input: TopologyInput = { ...NO_VARIANCE, items: [{ id: "one", size: "one" }], calls: { one: calls }, units: { unit: weights }, context, policies: Object.values(presetOf), runs: 1 };
          const rows = simulateTopologies(input).rows;
          const costOf = (id: string): number => rows.find((row) => row.policy === id)?.cost["unit"]?.total.p50 ?? Number.NaN;
          const keepWarm = rows.find((row) => row.policy === "T8")?.cost["unit"]?.parts.parent ?? 0;
          const rule = contextChoice(calls, context, weights, { keepWarm, policies: ["continue", "clear", "fresh", "fork"] });
          const costs = Object.entries(presetOf).map(([policy, id]) => [policy, costOf(id)] as const);
          const least = Math.min(...costs.map(([, cost]) => cost));
          // A tie has no single cheapest preset, so the check skips it.
          if (costs.filter(([, cost]) => Math.abs(cost - least) <= 1e-9 * least).length > 1) return;
          const cheapest = costs.find(([, cost]) => cost === least)?.[0];
          expect(rule.choice).toBe(cheapest);
          expect(rule.costs.continue).toBeCloseTo(costOf("T3"), 6);
          expect(rule.costs.clear).toBeCloseTo(clearCost(calls, context, weights).total, 6);
          expect(rule.costs.fork).toBeCloseTo(forkCost(calls, context, weights).total + keepWarm, 6);
        },
      ),
      { numRuns: 150, seed: seedOf("topology context rule") },
    );
  });

  it("takes a resume in place of continue after a wait longer than the cache life", () => {
    const short = contextChoice(30, CONTEXT, PRICE_5M, { gapMinutes: 4 });
    const long = contextChoice(30, CONTEXT, PRICE_5M, { gapMinutes: 6, policies: ["resume"] });
    expect(short.live).toBe("continue");
    expect(long).toMatchObject({ live: "resume", choice: "resume" });
    // The resume writes the mean context again: (w_c − w_r)·161k = 193,200 price units more than continue.
    expect((long.costs.resume ?? 0) - (short.costs.continue ?? 0)).toBeCloseTo(1.2 * 161_000, 6);
    expect(contextChoice(30, CONTEXT, METER, { gapMinutes: 60, policies: ["resume"] }).costs.resume).toBeCloseTo(continueCost(30, CONTEXT, METER).total, 6);
  });
});
