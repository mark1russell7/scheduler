import { seedOf } from "@mark1russell7/rigor-generators";
import { equivariant, relationProperty } from "@mark1russell7/rigor-testkit/metamorphic";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { PolicySpec } from "../policy.ts";
import {
  compareSimulations,
  costOfDelayScores,
  fitSizeLaws,
  replaySimulation,
  simulate,
  simulationProblems,
  simulationSeeds,
  withPriorities,
  type SimulationInput,
  type SimulationJob,
  type Speedup,
} from "./index.ts";

const FIFO: PolicySpec = { kind: "fifo" };

/** This function gives an input with one worker, fixed sizes, the policy `fifo`, no worth and one run. */
function input(jobs: readonly SimulationJob[], extra: Partial<SimulationInput> = {}): SimulationInput {
  return { jobs, workers: 1, horizonDays: 10, policy: FIFO, runs: 1, seed: 1, worthOf: [], ...extra };
}

/** This function gives the ship day of each job of the first run, with `null` for a job that does not ship. */
function ships(given: SimulationInput): Readonly<Record<string, number | null>> {
  return simulate({ ...given, keepRuns: true }).runs?.[0]?.ships ?? {};
}

describe("simulate on fixed sizes", () => {
  it("ships a chain in order and gives the curve, the volume, the finish and the chain", () => {
    const result = simulate(input([{ id: "a", size: 1, value: 2, group: "g" }, { id: "b", size: 2, value: 3, deps: ["a"], group: "g" }]));
    expect(result.curve.days).toHaveLength(11);
    expect(result.curve.value.map((band) => band.p50)).toEqual([0, 2, 2, 5, 5, 5, 5, 5, 5, 5, 5]);
    // The area over 10 days: 2 * (10 - 1) + 3 * (10 - 3).
    expect(result.volume.estimate).toBe(39);
    expect(result.groups).toEqual([{ group: "g", p50: 3, p80: 3, finished: 1, chain: { a: 1, b: 1 } }]);
    expect(result.critical).toEqual({ a: 1, b: 1 });
    expect(result.curve.velocity[3]?.p50).toBeCloseTo(5 / 3);
  });

  it("frees the worker during the review, and holds the dependent job until the ship", () => {
    const review = { delay: { median: 2, spread: 0 }, fixChance: 0, fixDelay: { median: 1, spread: 0 } };
    const got = ships(input([{ id: "a", size: 1 }, { id: "b", size: 1, deps: ["a"] }, { id: "c", size: 1 }], { review }));
    // The work of a ends at day 1 and a ships at day 3. The free worker does c from day 1 to day 2. Then b waits for the ship of a.
    expect(got["a"]).toBeCloseTo(3);
    expect(got["c"]).toBeCloseTo(4);
    expect(got["b"]).toBeCloseTo(6);
  });

  it("gives the start of each job in the run record, also of a job that ships after the horizon", () => {
    const review = { delay: { median: 2, spread: 0 }, fixChance: 0, fixDelay: { median: 1, spread: 0 } };
    const run = simulate({ ...input([{ id: "a", size: 1 }, { id: "b", size: 1, deps: ["a"] }, { id: "c", size: 1 }, { id: "d", size: 9 }, { id: "e", size: 1 }], { review }), keepRuns: true }).runs?.[0];
    // One worker takes a, c and d. The dependency on a holds b until day 3, and d holds the worker until the horizon.
    expect(run?.starts).toEqual({ a: 0, b: null, c: 1, d: 2, e: null });
    expect(run?.ships["d"]).toBeNull();
  });

  it("adds a fix round with the chance 1 up to the most rounds", () => {
    const review = { delay: { median: 1, spread: 0 }, fixChance: 1, fixDelay: { median: 0.5, spread: 0 }, maxRounds: 2 };
    expect(ships(input([{ id: "a", size: 1 }], { review }))["a"]).toBeCloseTo(3);
  });

  it("divides the later work times of the target of a speedup edge by its factor", () => {
    const jobs = [{ id: "s", size: 1 }, { id: "x", size: 4, deps: ["s"], queue: "fast" }, { id: "y", size: 4, deps: ["x"] }];
    const speedups: Speedup[] = [{ job: "s", factor: 2, target: { kind: "queue", queue: "fast" } }];
    expect(ships(input(jobs, { speedups }))).toEqual({ s: 1, x: 3, y: 7 });
    expect(ships(input(jobs, { speedups: [{ job: "s", factor: 4, target: { kind: "workers" } }] }))).toEqual({ s: 1, x: 2, y: 3 });
    expect(ships(input(jobs))).toEqual({ s: 1, x: 5, y: 9 });
    expect(ships(input(jobs, { horizonDays: 8 }))).toEqual({ s: 1, x: 5, y: null });
  });

  it("starts no job before the first worker of the steps", () => {
    expect(ships(input([{ id: "a", size: 1 }, { id: "b", size: 1 }], { workers: [{ day: 0, count: 0 }, { day: 2, count: 2 }] }))).toEqual({ a: 3, b: 3 });
  });

  it("adds the new jobs of a stream with the whole part of the rate on each day", () => {
    const got = ships(input([], { horizonDays: 5, workers: 4, arrivals: [{ id: "n", rate: 2, size: 0.25, value: 1 }] }));
    expect(Object.keys(got)).toHaveLength(10);
    const half = ships(input([], { horizonDays: 40, workers: 4, arrivals: [{ id: "n", rate: 0.5, size: 0.25 }] }));
    expect(Object.keys(half).length).toBeGreaterThan(5);
    expect(Object.keys(half).length).toBeLessThan(35);
  });

  it("gives a group that does not finish no finish day", () => {
    const result = simulate(input([{ id: "a", size: 20, group: "g" }]));
    expect(result.groups).toEqual([{ group: "g", p50: null, p80: null, finished: 0, chain: {} }]);
    expect(result.critical).toEqual({ a: 0 });
  });
});

describe("the worth", () => {
  it("is the area of the value of the job, with its work first", () => {
    const result = simulate(input([{ id: "x", size: 3 }, { id: "a", size: 2, value: 5 }], { worthOf: ["a"] }));
    // With a first, a ships at day 2, so its area over 10 days is 5 * 8. The inert run has no value.
    expect(result.worth).toEqual([{ job: "a", estimate: 40, low: 40, high: 40, level: 0.95, n: 1 }]);
  });

  it("counts the value of the dependent jobs that the job opens", () => {
    const result = simulate(input([{ id: "a", size: 1 }, { id: "b", size: 1, value: 1, deps: ["a"] }], { worthOf: ["a", "b"] }));
    // With a first, b ships at day 2 and gives 1 * 8. With a inert, b does not start.
    expect(result.worth.map((each) => [each.job, each.estimate])).toEqual([["a", 8], ["b", 8]]);
  });
});

describe("the size laws", () => {
  it("fits a lognormal law for each class with two values or more", () => {
    const fit = fitSizeLaws([{ size: "S", days: 1 }, { size: "S", days: Math.E ** 2 }, { size: "M", days: 3 }]);
    expect(fit.laws["S"]?.median).toBeCloseTo(Math.E);
    expect(fit.laws["S"]?.spread).toBeCloseTo(Math.SQRT2);
    expect(fit.laws["S"]?.n).toBe(2);
    expect(fit.skipped.map((each) => each.size)).toEqual(["M"]);
  });

  it("draws the work times of a class around its median", () => {
    const sizes = { S: { median: 2, spread: 0.5 } };
    const result = simulate({ ...input([{ id: "a", size: "S", value: 1 }], { sizes, runs: 400, horizonDays: 30 }), keepRuns: true });
    const days = (result.runs ?? []).map((run) => run.ships["a"] as number).sort((a, b) => a - b);
    expect(days[200]).toBeGreaterThan(1.7);
    expect(days[200]).toBeLessThan(2.3);
    expect(result.curve.value[2]?.p10).toBe(0);
    expect(result.curve.value[4]?.p90).toBe(1);
  });
});

describe("simulationProblems", () => {
  it("accepts a good input", () => {
    expect(simulationProblems(input([{ id: "a", size: "S", deps: [] }], { sizes: { S: { median: 1, spread: 0.2 } } }))).toEqual([]);
  });

  it("finds a cycle, an unknown job, an unknown class and bad numbers", () => {
    const problems = simulationProblems(
      input([{ id: "a", size: "X", deps: ["b"] }, { id: "b", size: 1, deps: ["a", "z"] }], {
        workers: [{ day: 1, count: 1.5 }],
        horizonDays: 0,
        runs: 0,
        speedups: [{ job: "q", factor: 0, target: { kind: "queue", queue: "nope" } }],
        review: { delay: { median: 0, spread: 0 }, fixChance: 2, fixDelay: { median: 1, spread: -1 } },
        policy: { kind: "unknown" },
      }),
    );
    for (const part of ["cycle", "unknown job z", "unknown size class X", "first step", "whole count", "horizon", "runs", "unknown job q", "factor above 0", "unknown queue nope", "review delay", "fix delay", "fix round"]) {
      expect(problems.join(" ")).toContain(part);
    }
    expect(problems.length).toBeGreaterThan(13);
  });

  it("finds a job of a queue that is not in the tree", () => {
    expect(simulationProblems(input([{ id: "a", size: 1, queue: "b" }], { tree: { queues: [{ id: "a", share: 1 }], spill: null } })).join(" ")).toContain("b");
  });

  it("makes simulate refuse a bad input", () => {
    expect(() => simulate(input([{ id: "a", size: 1, deps: ["a"] }]))).toThrow(RangeError);
  });
});

describe("compareSimulations", () => {
  const jobs: SimulationJob[] = [{ id: "a", size: 3, value: 1 }, { id: "b", size: 1, value: 9 }];

  it("runs each policy on the same seeds and gives the paired difference from the first", () => {
    const given = input(jobs, { runs: 3 });
    const ranked = withPriorities(given, costOfDelayScores(given));
    expect(ranked.jobs.map((job) => [job.id, job.priority])).toEqual([["a", 1], ["b", 0]]);
    const rows = compareSimulations(ranked, [
      { label: "fifo", policy: FIFO },
      { label: "cd3", policy: { kind: "strict-priority" } },
    ]);
    expect(rows.map((row) => row.label)).toEqual(["fifo", "cd3"]);
    expect(rows[0]?.difference.estimate).toBe(0);
    // FIFO takes a first (the lower id), so b ships at day 4. Strict priority ships b at day 1 and a at day 4: 9 * 3 - 1 * 1 more.
    expect(rows[1]?.difference.estimate).toBe(26);
    expect(rows[0]?.simulation.record.seeds).toEqual(rows[1]?.simulation.record.seeds);
    expect(rows[0]?.simulation.runs).toBeUndefined();
  });

  it("refuses an empty list and two equal labels", () => {
    expect(() => compareSimulations(input(jobs), [])).toThrow(RangeError);
    expect(() => compareSimulations(input(jobs), [{ label: "a", policy: FIFO }, { label: "a", policy: FIFO }])).toThrow(RangeError);
  });
});

describe("the record", () => {
  it("holds the hash of the input and the seed of each run", () => {
    const given = input([{ id: "a", size: 1 }], { runs: 4 });
    const { record } = simulate(given);
    expect(record.schema).toBe("scheduler-simulation/1");
    expect(record.input).toMatch(/^[0-9a-f]{64}$/);
    expect(record.seeds).toEqual(simulationSeeds(given));
    expect(new Set(record.seeds).size).toBe(4);
    expect(simulate({ ...given, seed: 2 }).record.input).not.toBe(record.input);
  });

  const given = input(
    [{ id: "a", size: "S", value: 2 }, { id: "b", size: "M", value: 3, deps: ["a"] }, { id: "c", size: "S", value: 1 }],
    { sizes: { S: { median: 1, spread: 0.5 }, M: { median: 3, spread: 0.8 } }, workers: 2, runs: 6, seed: 7, worthOf: ["a", "b", "c"] },
  );

  it("holds the bands of the curve, the volume and the worth of each job", () => {
    const result = simulate(given);
    expect(result.record.curve).toEqual(result.curve);
    expect(result.record.volume).toEqual(result.volume);
    expect(result.record.worth.map((each) => each.job)).toEqual(["a", "b", "c"]);
    expect(result.record.worth).toEqual(result.worth);
  });

  it("gives the same record from the same seed, also after a pass through JSON text", () => {
    const stored = JSON.parse(JSON.stringify(simulate(given).record)) as ReturnType<typeof simulate>["record"];
    expect(simulate(given).record).toEqual(stored);
    expect(replaySimulation(stored, given)).toMatchObject({ same: true, problems: [] });
    expect(replaySimulation(stored, given).record).toEqual(stored);
  });

  it("refuses an input that has not the hash of the record, and runs nothing", () => {
    const { record } = simulate(given);
    const other = replaySimulation(record, { ...given, seed: 8 });
    expect(other.same).toBe(false);
    expect(other.record).toBeUndefined();
    expect(other.problems).toEqual(["The input does not have the hash of the record."]);
  });

  it("names the fields of a record that a run does not give again", () => {
    const { record } = simulate(given);
    const tampered = { ...record, worth: record.worth.map((each, at) => (at === 0 ? { ...each, estimate: each.estimate + 1 } : each)), seeds: [...record.seeds].reverse() };
    expect(replaySimulation(tampered, given)).toMatchObject({ same: false, problems: ["seeds", "worth"] });
    expect(replaySimulation({ ...record, schema: "other" as typeof record.schema }, given).same).toBe(false);
  });
});

// The arbitraries of the properties: small dependency graphs with laws, groups, queues, reviews, speedups and streams.
const SIZES = { S: { median: 1, spread: 0.6 }, M: { median: 3, spread: 0.9 } };
const POLICY_KINDS: readonly PolicySpec[] = [FIFO, { kind: "strict-priority" }, { kind: "shortest-job" }, { kind: "earliest-deadline" }, { kind: "fair-share" }, { kind: "multiqueue" }];

const jobsArb = fc.integer({ min: 1, max: 7 }).chain((count) =>
  fc.tuple(
    ...Array.from({ length: count }, (_, index) =>
      fc.record({
        size: fc.oneof(fc.constantFrom("S", "M"), fc.double({ min: 0.1, max: 4, noNaN: true })),
        value: fc.integer({ min: 0, max: 5 }),
        deps: fc.subarray(Array.from({ length: index }, (_, dep) => `j${dep}`), { maxLength: Math.min(2, index) }),
        group: fc.constantFrom("g0", "g1", undefined),
        queue: fc.constantFrom("q0", "q1"),
        priority: fc.integer({ min: 0, max: 3 }),
        deadline: fc.option(fc.integer({ min: 1, max: 20 }), { nil: undefined }),
      }).map((job): SimulationJob => ({ id: `j${index}`, ...job })),
    ),
  ),
);

const inputArb: fc.Arbitrary<SimulationInput> = fc
  .record({
    jobs: jobsArb,
    workers: fc.integer({ min: 1, max: 3 }),
    horizonDays: fc.integer({ min: 3, max: 25 }),
    policy: fc.constantFrom(...POLICY_KINDS),
    runs: fc.integer({ min: 1, max: 5 }),
    seed: fc.nat({ max: 1_000_000 }),
    review: fc.option(fc.record({ delay: fc.constant({ median: 0.5, spread: 0.5 }), fixChance: fc.double({ min: 0, max: 0.6, noNaN: true }), fixDelay: fc.constant({ median: 0.3, spread: 0.4 }) }), { nil: undefined }),
    rate: fc.constantFrom(0, 0.5, 1.5),
    factor: fc.double({ min: 0.5, max: 3, noNaN: true }),
  })
  .map(({ rate, factor, ...rest }) => ({
    ...rest,
    sizes: SIZES,
    worthOf: [],
    speedups: [{ job: "j0", factor, target: { kind: "workers" } }],
    arrivals: rate === 0 ? [] : [{ id: "new", rate, size: "S", value: 1, queue: "q0" }],
  }));

describe("the laws of the simulator", () => {
  it("keeps p10 <= p50 <= p90 in each band", async () => {
    await fc.assert(
      fc.property(inputArb, (given) => {
        const result = simulate(given);
        for (const band of [...result.curve.value, ...result.curve.velocity, ...result.curve.acceleration]) {
          expect(band.p10).toBeLessThanOrEqual(band.p50);
          expect(band.p50).toBeLessThanOrEqual(band.p90);
        }
        for (const group of result.groups) if (group.p50 !== null && group.p80 !== null) expect(group.p50).toBeLessThanOrEqual(group.p80);
        expect(result.volume.low).toBeLessThanOrEqual(result.volume.high);
      }),
      { numRuns: 60, seed: seedOf("simulate bands") },
    );
  });

  it("gives the same output for the same seed", async () => {
    await fc.assert(
      fc.property(inputArb, (given) => {
        expect(simulate({ ...given, keepRuns: true })).toEqual(simulate({ ...given, keepRuns: true }));
      }),
      { numRuns: 30, seed: seedOf("simulate same seed") },
    );
  });

  it("gives the worth 0 to a job with no value, no dependent job and no speedup edge", async () => {
    await fc.assert(
      fc.property(inputArb, (given) => {
        const lone: SimulationJob = { id: "lone", size: "M", value: 0, queue: "q1" };
        const result = simulate({ ...given, jobs: [...given.jobs, lone], worthOf: ["lone"] });
        expect(result.worth).toEqual([{ job: "lone", estimate: 0, low: 0, high: 0, level: 0.95, n: given.runs }]);
      }),
      { numRuns: 40, seed: seedOf("simulate worth zero") },
    );
  });

  it("with one worker and fifo, never makes a group finish later with a speedup factor above 1", async () => {
    const factors = fc.double({ min: 1, max: 5, noNaN: true });
    const targets = fc.constantFrom<Speedup["target"]>({ kind: "workers" }, { kind: "queue", queue: "q1" }, { kind: "group", group: "g0" });
    await fc.assert(
      fc.property(inputArb, factors, targets, fc.nat({ max: 6 }), (given, factor, target, source) => {
        const jobs = [...given.jobs, { id: "z", size: 1, group: "g0", queue: "q1" }];
        const base: SimulationInput = { ...given, jobs, workers: 1, policy: FIFO, review: undefined, arrivals: [], speedups: [] };
        const job = jobs[source % jobs.length]?.id as string;
        const fast = simulate({ ...base, speedups: [{ job, factor, target }], keepRuns: true });
        const slow = simulate({ ...base, keepRuns: true });
        (fast.runs ?? []).forEach((run, index) => {
          const before = slow.runs?.[index]?.ships ?? {};
          for (const group of ["g0", "g1"]) {
            const members = jobs.filter((each) => each.group === group).map((each) => each.id);
            const finish = (record: Readonly<Record<string, number | null>>): number => Math.max(...members.map((id) => record[id] ?? Number.POSITIVE_INFINITY));
            if (members.length > 0) expect(finish(run.ships)).toBeLessThanOrEqual(finish(before) + 1e-9);
          }
        });
      }),
      { numRuns: 80, seed: seedOf("simulate speedup") },
    );
  });

  it("scales the curve and the volume with the values", async () => {
    const scale = equivariant<SimulationInput, { readonly p50: readonly number[]; readonly volume: number }, number>("a scale of each value", {
      param: fc.constantFrom(2, 4, 0.5),
      change: (given, by) => ({ ...given, jobs: given.jobs.map((job) => ({ ...job, value: (job.value ?? 0) * by })), arrivals: (given.arrivals ?? []).map((stream) => ({ ...stream, value: (stream.value ?? 0) * by })) }),
      map: (output, by) => ({ p50: output.p50.map((value) => value * by), volume: output.volume * by }),
    });
    const run = (given: SimulationInput): { readonly p50: readonly number[]; readonly volume: number } => {
      const result = simulate(given);
      return { p50: result.curve.value.map((band) => band.p50), volume: result.volume.estimate };
    };
    await fc.assert(relationProperty(run, scale, inputArb), { numRuns: 40, seed: seedOf("simulate value scale") });
  });
});
