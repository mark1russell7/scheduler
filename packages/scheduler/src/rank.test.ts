/**
 * The tests of the rank, from its meaning: a rank is a list of numbers, the lower rank comes first, then the older `since`, and then
 * the lower id. The model of the properties is the smallest job by a plain search over all pairs, so it shares no code with the rank.
 */
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Job } from "./model.ts";
import { lowest, lowestNumber, ranked, type Rank } from "./rank.ts";

/** This function gives a job with only the facts that a rank reads. */
function job(id: string, since = 0): Job {
  return { id, queue: "a", size: 1, needs: {}, deps: [], priority: 0, affinity: null, since };
}

/** The ranks of the examples, by the id of the job. */
function table(ranks: Readonly<Record<string, Rank>>): (job: Job) => Rank {
  return ({ id }) => ranks[id] ?? [];
}

/** This function tells if the first list is lower than the second: the first number that differs decides. */
function lower(a: readonly (number | string)[], b: readonly (number | string)[]): boolean {
  const pairs = a.map((one, index): readonly [number | string, number | string] => [one, b[index] ?? one]);
  const [one, other] = pairs.find(([x, y]) => x !== y) ?? [0, 0];
  return typeof one === "string" ? one.localeCompare(String(other), "en") < 0 : one < Number(other);
}

const LETTERS = "abcdefghijkl";
/** Small numbers give many equal ranks and equal times. The ids are single letters in a mixed order, and each id occurs one time. */
const jobsArb = fc
  .array(fc.record({ since: fc.nat(2), rank: fc.tuple(fc.integer({ min: -1, max: 1 }), fc.integer({ min: -1, max: 1 }), fc.integer({ min: -1, max: 1 })) }), { maxLength: LETTERS.length })
  .chain((facts) =>
    fc.shuffledSubarray([...LETTERS], { minLength: facts.length, maxLength: facts.length }).map((ids) => facts.map(({ since, rank }, index) => ({ job: job(ids[index] ?? "", since), rank }))),
  );

describe("the ready job with the lowest rank", () => {
  it("is null with no ready job, and the only job with one job", () => {
    expect(lowest([], () => [0])).toBeNull();
    expect(lowest([job("a")], () => [7])).toEqual({ job: "a" });
  });

  it("is the same job at each place of the list: the first, the middle and the last", () => {
    const rank = table({ a: [2], b: [1], c: [3] });
    for (const order of ["bac", "abc", "acb"]) expect(lowest([...order].map((id) => job(id)), rank), order).toEqual({ job: "b" });
  });

  it("reads the first number of the rank before the second, and the last number before the time", () => {
    expect(lowest([job("a"), job("b")], table({ a: [1, 0], b: [0, 9] }))).toEqual({ job: "b" });
    expect(lowest([job("a"), job("b")], table({ a: [0, 9], b: [1, 0] }))).toEqual({ job: "a" });
    expect(lowest([job("a", 1), job("b", 2)], table({ a: [0, 0, 1], b: [0, 0, 0] }))).toEqual({ job: "b" });
    expect(lowest([job("a", 2), job("b", 1)], table({ a: [0, 0, 0], b: [0, 0, 1] }))).toEqual({ job: "a" });
  });

  it("is the oldest job of an equal rank, also when a younger job has a lower id", () => {
    const equal = (): Rank => [1, 1];
    expect(lowest([job("a", 5), job("b", 3)], equal)).toEqual({ job: "b" });
    expect(lowest([job("b", 3), job("a", 5)], equal)).toEqual({ job: "b" });
  });

  it("is the lowest id with an equal rank and an equal time, at each place of the list", () => {
    for (const order of ["abc", "bac", "cba"]) expect(lowest([...order].map((id) => job(id, 4)), () => [1]), order).toEqual({ job: "a" });
  });

  it("puts minus infinity first and infinity last, and two infinite numbers are equal", () => {
    expect(lowest([job("a"), job("b")], table({ a: [Infinity], b: [5] }))).toEqual({ job: "b" });
    expect(lowest([job("a"), job("b")], table({ a: [-1e308], b: [-Infinity] }))).toEqual({ job: "b" });
    expect(lowest([job("b", 1), job("a", 2)], () => [Infinity])).toEqual({ job: "b" });
  });

  it("has no lower job in the list (property)", async () => {
    await fc.assert(
      fc.property(jobsArb, (items) => {
        const key = (item: { readonly job: Job; readonly rank: Rank }): readonly (number | string)[] => [...item.rank, item.job.since, item.job.id];
        const smallest = items.find((item) => items.every((other) => other === item || lower(key(item), key(other))));
        const ranks = new Map(items.map((item) => [item.job.id, item.rank]));
        const jobs = items.map((item) => item.job);
        const rank = ({ id }: Job): Rank => ranks.get(id) ?? [];
        expect(lowest(jobs, rank)).toEqual(smallest === undefined ? null : { job: smallest.job.id });
      }),
      { numRuns: 500 },
    );
  });
});

describe("the ready job with the lowest number", () => {
  it("is null with no ready job, and it asks for the number of each job one time", () => {
    expect(lowestNumber([], () => 0)).toBeNull();
    const asked: string[] = [];
    lowestNumber([job("b", 1), job("a", 0), job("c", 2)], ({ id }) => asked.push(id));
    expect(asked).toEqual(["b", "a", "c"]);
  });

  it("is the job with the lowest number, also when the number is above 0 and the job is old or young", () => {
    expect(lowestNumber([job("a", 0), job("b", 9)], ({ id }) => (id === "a" ? 8 : 7))).toEqual({ job: "b" });
    expect(lowestNumber([job("b", 9), job("a", 0)], ({ id }) => (id === "a" ? 8 : 7))).toEqual({ job: "b" });
  });

  it("keeps the first job of an equal number when the next job is younger, and takes the next job when it is older", () => {
    expect(lowestNumber([job("b", 1), job("a", 2)], () => 3)).toEqual({ job: "b" });
    expect(lowestNumber([job("a", 2), job("b", 1)], () => 3)).toEqual({ job: "b" });
  });

  it("is the lowest id with an equal number and an equal time, at each place of the list", () => {
    for (const order of ["abc", "bac", "cba"]) expect(lowestNumber([...order].map((id) => job(id, 4)), () => 1), order).toEqual({ job: "a" });
  });

  it("is the job of the rank with one number (property)", async () => {
    await fc.assert(
      fc.property(jobsArb, (items) => {
        const ranks = new Map(items.map((item) => [item.job.id, item.rank[0]]));
        const jobs = items.map((item) => item.job);
        const rank = ({ id }: Job): number => ranks.get(id) ?? 0;
        expect(lowestNumber(jobs, rank)).toEqual(lowest(jobs, (each) => [rank(each)]));
      }),
      { numRuns: 500 },
    );
  });
});

describe("the jobs in the order of their ranks", () => {
  it("has each job one time, from the lowest rank, and does not change the input", () => {
    const jobs = [job("d", 1), job("c", 1), job("b", 0), job("a", 9)];
    const given = [...jobs];
    expect(ranked(jobs, table({ a: [0], b: [1], c: [1], d: [1] })).map(({ id }) => id)).toEqual(["a", "b", "c", "d"]);
    expect(jobs).toEqual(given);
    expect(ranked([], () => [])).toEqual([]);
  });

  it("starts with the lowest job, and the rest has the same rule (property)", async () => {
    await fc.assert(
      fc.property(jobsArb, (items) => {
        const ranks = new Map(items.map((item) => [item.job.id, item.rank]));
        const rank = ({ id }: Job): Rank => ranks.get(id) ?? [];
        const order: Job[] = [];
        let rest = items.map((item) => item.job);
        for (let next = lowest(rest, rank); next !== null; next = lowest(rest, rank)) {
          const { job: id } = next;
          order.push(...rest.filter((each) => each.id === id));
          rest = rest.filter((each) => each.id !== id);
        }
        expect(ranked(items.map((item) => item.job), rank)).toEqual(order);
      }),
      { numRuns: 300 },
    );
  });
});
