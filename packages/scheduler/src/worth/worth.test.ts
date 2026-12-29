/**
 * The worth of each item through the impact graph. The properties run over random graphs with item edges, group edges and cycles.
 */
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { savedPart, worthEdgesIn, worthOf, worthPaths, worthProblems, type WorthItem } from "./index.ts";

/** The seeds of the properties: `SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["SEED"], [seedOf("impact worth") | 0]);
const GROUPS = ["area:a", "area:b", "tokens"];
const COUNT = 8;

const numberArb = (max: number): fc.Arbitrary<number> => fc.integer({ min: 0, max: max * 10 }).map((n) => n / 10);
const factorArb = fc.constantFrom(0.5, 1, 1.05, 1.2, 1.5, 2, 10);
const edgeArb = fc.record({ to: fc.oneof(fc.nat({ max: COUNT }).map((n) => `t/${n}`), fc.constantFrom(...GROUPS, "area:none")), factor: factorArb });
/** The arbitrary of a graph. The ref `t/8` and the group `area:none` name no target of the graph. */
const graphArb: fc.Arbitrary<WorthItem[]> = fc
  .array(
    fc.record({
      value: numberArb(100),
      valueOnce: fc.option(numberArb(50), { nil: undefined }),
      hours: fc.integer({ min: 1, max: 2000 }).map((n) => n / 2),
      groups: fc.subarray(GROUPS).map((ids) => ids.map((id) => ({ id, share: id === "tokens" ? 0.2 : 1 }))),
      speeds: fc.array(edgeArb, { maxLength: 4 }),
    }),
    { minLength: 1, maxLength: COUNT },
  )
  .map((items) => items.map((item, i) => ({ ref: `t/${i}`, ...item })));

/** The arbitrary of a graph with no cycle and no group: each edge goes to a later item. */
const chainArb: fc.Arbitrary<WorthItem[]> = graphArb.map((items) =>
  items.map(({ groups: _groups, ...item }, i) => ({ ...item, speeds: item.speeds?.flatMap((edge, k) => (i + k + 1 < items.length ? [{ ...edge, to: `t/${i + k + 1}` }] : [])) })),
);

const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
const total = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);

describe("the worth of an item", () => {
  it("counts the value of the target for the saved time, along the path, with a damping after the first edge", () => {
    const items: WorthItem[] = [
      { ref: "t/a", value: 1, hours: 2, speeds: [{ to: "t/b", factor: 2 }] },
      { ref: "t/b", value: 24, hours: 10, speeds: [{ to: "t/c", factor: 1.25 }] },
      { ref: "t/c", value: 48, hours: 20 },
    ];
    const {
      items: [a, b, c],
      converged,
    } = worthOf(items, 30, { damping: 0.5 });
    expect(converged).toBe(true);
    expect(c).toMatchObject({ direct: 1440, gain: 0, worth: 1440, perHour: 72, edges: [] });
    // b saves 20 h x (1 - 1/1.25) = 4 h of c: 48 points a day for 4/24 day are 8 points.
    expect(b?.gain).toBeCloseTo(8);
    expect(b?.worth).toBeCloseTo(728);
    // a saves 5 h of b: 24 points a day for 5/24 day are 5 points. The gain of b is 8 points for 30 days, damped by 0.5.
    expect(a?.edges[0]).toMatchObject({ to: "t/b", kind: "item", targets: 1, savedHours: 5 });
    expect(a?.edges[0]?.direct).toBeCloseTo(5);
    expect(a?.edges[0]?.through).toBeCloseTo((8 * 0.5 * 5) / 24 / 30);
    expect(a?.perHour).toBeCloseTo((30 + 5 + (8 * 0.5 * 5) / 24 / 30) / 2);
  });

  it("counts a group edge for each member with its share, and not for the item of the edge", () => {
    const items: WorthItem[] = [
      { ref: "t/a", value: 100, hours: 24, groups: [{ id: "ci", share: 1 }], speeds: [{ to: "ci", factor: 2 }, { to: "area:none", factor: 2 }] },
      { ref: "t/b", value: 10, hours: 24, groups: [{ id: "ci", share: 1 }] },
      { ref: "t/c", value: 10, hours: 24, groups: [{ id: "ci", share: 0.5 }] },
      { ref: "t/d", value: 10, hours: 24 },
    ];
    const result = worthOf(items);
    expect(result).toMatchObject({ horizonDays: 30, damping: 0.85 });
    expect(result.items[0]?.gain).toBeCloseTo(7.5);
    expect(result.items[0]?.edges).toMatchObject([{ kind: "group", targets: 2, savedHours: 18 }, { kind: "none", targets: 0, savedHours: 0, direct: 0 }]);
    expect(worthEdgesIn(items, "t/c", result)).toEqual([{ from: "t/a", to: "ci", factor: 2, worth: 2.5 }]);
    expect(worthEdgesIn(items, "t/d", result)).toEqual([]);
    expect(worthEdgesIn(items, "t/none", result)).toEqual([]);
  });

  it("gives the paths of an item, the largest first, and no path with an item two times", () => {
    const items: WorthItem[] = [
      { ref: "t/a", value: 1, hours: 24, speeds: [{ to: "t/b", factor: 2 }] },
      { ref: "t/b", value: 8, hours: 24, speeds: [{ to: "t/a", factor: 2 }, { to: "all", factor: 2 }] },
      { ref: "t/c", value: 600, hours: 24, groups: [{ id: "all", share: 1 }] },
    ];
    const paths = worthPaths(items, "t/a", 30, { damping: 1 });
    expect(paths.map((path) => path.refs)).toEqual([["t/a", "t/b", "all"], ["t/a", "t/b"]]);
    expect(paths[0]?.worth).toBeCloseTo((0.5 / 30) * 300);
    expect(paths[1]?.worth).toBeCloseTo(4);
    expect(worthPaths(items, "t/a", 30, { maxEdges: 1 }).map((path) => path.refs)).toEqual([["t/a", "t/b"]]);
    expect(worthPaths(items, "t/a", 30, { limit: 1 })).toHaveLength(1);
    expect(worthPaths(items, "t/none")).toEqual([]);
  });

  it("lists the edges that come in from the largest value, and equal values by the code units of their items", () => {
    const from = (ref: string, factor: number): WorthItem => ({ ref, value: 0, hours: 1, speeds: [{ to: "t/x", factor }] });
    const items = [from("t/b", 2), from("t/a", 2), from("t/Z", 2), from("t/big", 4), { ref: "t/x", value: 24, hours: 24 }];
    expect(worthEdgesIn(items, "t/x", worthOf(items)).map((edge) => edge.from)).toEqual(["t/big", "t/Z", "t/a", "t/b"]);
  });

  for (const seed of SEEDS) {
    it(`gives the value times the horizon for an item with no edge (seed ${seed})`, async () => {
      await fc.assert(
        fc.property(graphArb, fc.integer({ min: 1, max: 90 }), (items, days) => {
          worthOf(items, days).items.forEach((item, i) => {
            const source = items[i] as WorthItem;
            if (source.speeds?.length === 0) expect(near(item.worth, source.value * days + (source.valueOnce ?? 0))).toBe(true);
          });
        }),
        { seed },
      );
    });

    it(`never lowers a worth when an edge comes in (seed ${seed})`, async () => {
      await fc.assert(
        fc.property(graphArb, fc.nat(), edgeArb, (items, at, edge) => {
          const index = at % items.length;
          const before = worthOf(items);
          const after = worthOf(items.map((item, i) => (i === index ? { ...item, speeds: [...(item.speeds ?? []), edge] } : item)));
          before.items.forEach((item, i) => expect((after.items[i]?.worth ?? 0) - item.worth).toBeGreaterThanOrEqual(-1e-6 * Math.max(1, item.worth)));
        }),
        { seed },
      );
    });

    it(`converges for each graph, and a gain is the sum of its edges or the limit (seed ${seed})`, async () => {
      await fc.assert(
        fc.property(graphArb, (items) => {
          const result = worthOf(items);
          const limit = total(result.items.map((item) => item.direct));
          expect(result.converged).toBe(true);
          for (const item of result.items) {
            const sum = total(item.edges.map((edge) => edge.direct + edge.through));
            expect(Number.isFinite(item.worth)).toBe(true);
            expect(near(item.gain, Math.min(limit, sum))).toBe(true);
          }
        }),
        { seed },
      );
    });

    it(`gives the same worth for each order of the items (seed ${seed})`, async () => {
      await fc.assert(
        fc.property(graphArb.chain((items) => fc.tuple(fc.constant(items), fc.shuffledSubarray(items, { minLength: items.length }))), ([items, other]) => {
          const worths = new Map(worthOf(other).items.map((item) => [item.ref, item.worth]));
          for (const item of worthOf(items).items) expect(near(worths.get(item.ref) ?? Number.NaN, item.worth)).toBe(true);
        }),
        { seed },
      );
    });

    it(`gives a gain that is the sum of the paths, in a graph with no cycle and no group (seed ${seed})`, async () => {
      let examined = 0;
      await fc.assert(
        fc.property(chainArb, (items) => {
          const result = worthOf(items);
          // A gain at the limit is less than its paths.
          if (result.capped > 0) return;
          for (const { ref, gain } of result.items) {
            const paths = worthPaths(items, ref, 30, { maxEdges: COUNT, limit: Number.POSITIVE_INFINITY });
            expect(near(total(paths.map((path) => path.worth)), gain)).toBe(true);
            examined += paths.length;
          }
        }),
        { seed },
      );
      expect(examined).toBeGreaterThan(100);
    });

    it(`gives edges that come in with the value that they give to their items (seed ${seed})`, async () => {
      await fc.assert(
        fc.property(graphArb, (items) => {
          const result = worthOf(items);
          const given = new Map<string, number>();
          for (const { ref } of items) for (const edge of worthEdgesIn(items, ref, result)) given.set(edge.from, (given.get(edge.from) ?? 0) + edge.worth);
          for (const item of result.items) expect(near(given.get(item.ref) ?? 0, total(item.edges.map((edge) => edge.direct + edge.through)))).toBe(true);
        }),
        { seed },
      );
    });

    it(`finds no problem in a good graph (seed ${seed})`, async () => {
      await fc.assert(
        fc.property(graphArb, (items) => {
          expect(worthProblems(items)).toEqual([]);
        }),
        { seed },
      );
    });
  }

  it("converges for a cycle that would grow without the limit", () => {
    const ring = Array.from({ length: 4 }, (_, i): WorthItem => ({ ref: `t/${i}`, value: 1, hours: 720, groups: [{ id: "all", share: 1 }], speeds: [{ to: "all", factor: 10 }] }));
    const result = worthOf(ring, 30, { damping: 1 });
    expect(result).toMatchObject({ converged: true, capped: 4 });
    for (const item of result.items) expect(item.worth).toBeCloseTo(150);
  });

  it("tells that the iteration stopped before its end", () => {
    const items: WorthItem[] = [
      { ref: "t/a", value: 1, hours: 24, speeds: [{ to: "t/b", factor: 2 }] },
      { ref: "t/b", value: 1, hours: 24, speeds: [{ to: "t/a", factor: 2 }] },
    ];
    expect(worthOf(items, 30, { maxSteps: 1 })).toMatchObject({ steps: 1, converged: false });
    expect(worthOf(items, 30, { maxSteps: 1, tolerance: 1 })).toMatchObject({ steps: 1, converged: true });
  });

  it("gives no gain for a factor of 1 or less", () => {
    expect([0, 0.5, 1, 2, 4].map(savedPart)).toEqual([0, 0, 0, 0.5, 0.75]);
  });

  it("gives an empty result for no item, and 0 for a bad number", () => {
    expect(worthOf([])).toMatchObject({ items: [], converged: true, capped: 0 });
    expect(worthOf([{ ref: "t/a", value: Number.NaN, valueOnce: -1, hours: -2 }]).items[0]).toEqual({ ref: "t/a", direct: 0, gain: 0, worth: 0, hours: 0, perHour: 0, edges: [] });
  });

  it("gives each problem of a graph", () => {
    const items: WorthItem[] = [
      { ref: "t/a", value: -1, valueOnce: Number.NaN, hours: 0, groups: [{ id: "g", share: 2 }, { id: "g", share: 1 }], speeds: [{ to: "t/b", factor: -1 }] },
      { ref: "t/a", value: 1, hours: 1, groups: [{ id: "t/a", share: 1 }] },
    ];
    expect(worthProblems(items)).toEqual([
      "The item t/a needs a value of 0 or more.",
      "The item t/a needs a one-time value of 0 or more.",
      "The item t/a needs hours above 0.",
      "The item t/a has a group two times.",
      "The item t/a needs a share from 0 to 1 in the group g.",
      "The edge of t/a to t/b needs a factor of 0 or more.",
      "The item t/a is in the list two times.",
      "The id t/a is the ref of an item and the id of a group.",
    ]);
  });
});
