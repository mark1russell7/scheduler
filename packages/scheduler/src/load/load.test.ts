/**
 * The seeded load of a shared machine. The properties run over random loads, and small loads with fixed numbers hold each number of the score.
 */
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { POLICIES } from "../policies.ts";
import type { PolicyDefinition } from "../policy.ts";
import { compareLoads, loadJobs, loadProblems, runLoad, type LoadInput, type LoadKind, type LoadPolicy } from "./index.ts";

/** The seeds of the properties: `SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["SEED"], [seedOf("seeded load") | 0]);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const kinds: LoadKind[] = [
  {
    id: "test",
    share: 8,
    durationMs: { law: { family: "lognormal", mu: Math.log(40_000), sigma: 1 }, min: 200, max: HOUR },
    use: { law: { family: "lognormal", mu: Math.log(400), sigma: 0.7 }, min: 24, max: 12_000 },
    useOfLease: { law: { family: "lognormal", mu: Math.log(0.55), sigma: 0.38 }, min: 0.08, max: 1.8 },
    needs: { cores: { law: { family: "recorded", values: [0, 0, 0, 0, 1, 2, 4] } } },
  },
  { id: "browser", share: 2, durationMs: { law: 90_000 }, use: { law: 1500 }, useOfLease: { law: 0.5 }, needs: { cores: { law: 2 }, browser: { law: 1 } } },
];

const load: LoadInput = {
  resources: [
    { id: "memory", capacity: 8192 },
    { id: "cores", capacity: 8 },
    { id: "browser", capacity: 1 },
  ],
  resource: "memory",
  tree: { queues: [{ id: "a", share: 2 }, { id: "b", share: 1 }], spill: null },
  streams: [{ id: "burst", burstsPerHour: 90, more: 0.55, maxJobs: 8, gapMs: 20_000, kinds }],
  lease: { step: 64, min: 256 },
  timeError: 0.5,
  priorities: [{ priority: 0, chance: 0.05 }],
  priority: 5,
  policy: { kind: "fifo" },
  horizonMs: 2 * HOUR,
  largeFrom: 2048,
  seed: 7,
};

const POLICY_LIST: LoadPolicy[] = [
  { label: "fifo", policy: { kind: "fifo" } },
  { label: "strict", policy: { kind: "fifo" }, reservation: { afterMs: 0 } },
  { label: "shortest", policy: { kind: "shortest-job" } },
  { label: "largest", policy: { kind: "score-order" } },
  { label: "backfill", policy: { kind: "backfill", params: { unitMs: 1 } } },
  { label: "conservative", policy: { kind: "conservative-backfill", params: { unitMs: 1 } } },
  { label: "leases", policy: { kind: "lease-queue" } },
  { label: "lottery", policy: { kind: "lottery" } },
  { label: "stride", policy: { kind: "stride" } },
  { label: "drf", policy: { kind: "drf" } },
];

/** One stream of one kind with fixed numbers: each burst has one job. */
const plain = (rest: Partial<LoadInput> = {}, kind: Partial<LoadKind> = {}): LoadInput => ({
  resources: [{ id: "memory", capacity: 10 }],
  resource: "memory",
  tree: { queues: [{ id: "q", share: 1 }], spill: null },
  streams: [{ id: "s", burstsPerHour: 60, kinds: [{ id: "k", share: 1, durationMs: { law: MINUTE }, use: { law: 4 }, ...kind }] }],
  policy: { kind: "fifo" },
  horizonMs: HOUR,
  seed: 1,
  ...rest,
});

describe("the jobs of a load", () => {
  it("gives the same jobs for the same seed, and other jobs for another seed", () => {
    expect(loadJobs(load)).toEqual(loadJobs(structuredClone(load)));
    expect(loadJobs({ ...load, seed: 8 })).not.toEqual(loadJobs(load));
  });

  it("keeps the first jobs with a longer horizon, and the jobs of a stream with one more stream", async () => {
    await fc.assert(
      fc.property(fc.nat(), fc.integer({ min: 1, max: 60 }), (seed, minutes) => {
        const long = loadJobs({ ...load, seed });
        const horizonMs = minutes * MINUTE;
        expect(loadJobs({ ...load, seed, horizonMs })).toEqual(long.filter((each) => each.job.since < horizonMs));
        const heavy = { id: "heavy", burstsPerHour: 3, kinds: [{ id: "lab", share: 1, durationMs: { law: 12 * MINUTE }, use: { law: 2500 } }] };
        const both = loadJobs({ ...load, seed, streams: [heavy, ...load.streams] });
        expect(both.filter((each) => each.kind !== "lab")).toEqual(long);
      }),
      { seed: SEEDS[0] as number, numRuns: 25 },
    );
  });

  it("gives each lease from the use, in steps and not below the smallest lease", () => {
    for (const { job, use, kind, durationMs } of loadJobs(load)) {
      const lease = job.needs["memory"] as number;
      expect(lease % 64).toBe(0);
      expect(lease).toBeGreaterThanOrEqual(256);
      expect(job.score).toBe(lease);
      if (kind === "browser") expect([use, lease, durationMs, job.needs["browser"]]).toEqual([1500, 3008, 90_000, 1]);
      else expect(job.needs["browser"]).toBeUndefined();
    }
  });

  it("follows the rate, the size of a burst, the shares, the queues and the priorities", () => {
    const jobs = loadJobs({ ...load, horizonMs: 200 * HOUR });
    // The mean of a burst is (1 - 0.55^8) / 0.45 = 2.2036 jobs, so 200 hours give 39665 jobs.
    expect(jobs.length / 39_665).toBeCloseTo(1, 1);
    const part = (test: (each: (typeof jobs)[number]) => boolean): number => jobs.filter(test).length / jobs.length;
    expect(part((each) => each.kind === "browser")).toBeCloseTo(0.2, 1);
    expect(part((each) => each.job.queue === "a")).toBeCloseTo(0.5, 1);
    expect(Math.abs(part((each) => each.job.priority === 0) - 0.05)).toBeLessThan(0.01);
    // The expected time has a log error with the mean 0 and the SD 0.5.
    const errors = jobs.map((each) => Math.log((each.job.size as number) / each.durationMs));
    const middle = errors.reduce((sum, x) => sum + x, 0) / errors.length;
    expect(Math.abs(middle)).toBeLessThan(0.02);
    expect(Math.sqrt(errors.reduce((sum, x) => sum + (x - middle) ** 2, 0) / errors.length)).toBeCloseTo(0.5, 1);
  });

  it("changes only the expected times with another error of the time", () => {
    const without = (input: LoadInput) => loadJobs(input).map(({ job: { size: _size, ...job }, ...rest }) => ({ ...rest, job }));
    expect(without({ ...load, timeError: 0 })).toEqual(without(load));
    expect(loadJobs({ ...load, timeError: 0 }).every((each) => Math.abs((each.job.size as number) - each.durationMs) < 1e-6)).toBe(true);
  });
});

describe("a run of a load", () => {
  it("holds the leases inside each capacity, and starts each job after its arrival, for each policy", async () => {
    await fc.assert(
      fc.property(fc.nat(), fc.constantFrom(...POLICY_LIST), (seed, { policy, reservation }) => {
        const input = { ...load, seed, policy, reservation: reservation ?? undefined, horizonMs: HOUR };
        const run = runLoad(input);
        expect(run.samples).toHaveLength(60);
        for (const { at, waiting, running, used, held, capacity } of run.samples) {
          expect(held).toBeLessThanOrEqual(capacity);
          const now = run.jobs.filter((each) => each.start !== null && each.start <= at && (each.end === null || each.end > at));
          expect(running).toBe(now.length);
          expect(used).toBeCloseTo(now.reduce((sum, each) => sum + each.use, 0), 6);
          expect(waiting).toBe(run.jobs.filter((each) => !each.refused && each.job.since <= at && (each.start === null || each.start > at)).length);
          for (const { id, capacity: most } of input.resources) expect(now.reduce((sum, each) => sum + (each.job.needs[id] ?? 0), 0)).toBeLessThanOrEqual(most);
        }
        for (const { start, end, job, durationMs } of run.jobs) {
          if (start !== null) expect(start).toBeGreaterThanOrEqual(job.since);
          if (start !== null && end !== null) expect(end).toBeCloseTo(start + durationMs, 6);
        }
        const { score } = run;
        expect(score.jobs + score.refused).toBe(run.jobs.length);
        expect(score.finished).toBe(run.jobs.filter((each) => each.end !== null).length);
        expect(score.waiting).toBe(run.jobs.filter((each) => each.start === null && !each.refused).length);
      }),
      { seed: SEEDS[0] as number, numRuns: 30 },
    );
  });

  it("gives the same run again, and does not change its input", () => {
    const input = { ...load, policy: { kind: "lottery" } };
    const before = structuredClone(input);
    expect(runLoad(input)).toEqual(runLoad(input));
    expect(input).toEqual(before);
  });

  it("gives the numbers of one job", () => {
    const [only, ...others] = loadJobs(plain({ streams: [{ id: "s", burstsPerHour: 1, kinds: [{ id: "k", share: 1, durationMs: { law: 6 * MINUTE }, use: { law: 5 }, useOfLease: { law: 0.625 } }] }], seed: 3 }));
    expect(others).toEqual([]);
    const { score, jobs, samples } = runLoad(plain({ streams: [{ id: "s", burstsPerHour: 1, kinds: [{ id: "k", share: 1, durationMs: { law: 6 * MINUTE }, use: { law: 5 }, useOfLease: { law: 0.625 } }] }], seed: 3, largeFrom: 8 }));
    const since = only?.job.since as number;
    expect(jobs).toEqual([{ ...only, start: since, end: since + 6 * MINUTE, refused: false }]);
    // A use of 5 on a lease of 8, for 6 of 60 minutes, on a capacity of 10.
    expect(score).toEqual({ jobs: 1, finished: 1, waiting: 0, refused: 0, waitMeanMs: 0, waitP95Ms: 0, waitMaxMs: 0, large: 1, largeWaitMeanMs: 0, useOfCapacity: expect.closeTo(0.05, 9), unusedLease: expect.closeTo(0.375, 9), overMs: 0 });
    expect(samples.filter((each) => each.held === 8 && each.used === 5 && each.running === 1)).toHaveLength(6);
  });

  it("refuses a job above the largest capacity, and does not count its wait", () => {
    const run = runLoad(plain({}, { use: { law: 11 } }));
    expect(run.score).toMatchObject({ jobs: 0, finished: 0, waiting: 0, waitMeanMs: 0, waitP95Ms: 0, waitMaxMs: 0, useOfCapacity: 0, unusedLease: 0, refused: run.jobs.length });
    expect(run.jobs.length).toBeGreaterThan(0);
    // A later step makes the job fit, so it waits for the step.
    const later = runLoad(plain({ capacitySteps: [{ at: 30 * MINUTE, capacity: 11 }] }, { use: { law: 11 } }));
    expect(later.score.refused).toBe(0);
    expect(later.jobs[0]?.start).toBe(30 * MINUTE);
    expect(later.samples.map((each) => each.capacity)).toEqual([...Array(30).fill(10), ...Array(30).fill(11)]);
  });

  it("counts the time for which the use is above the capacity, and a use above the leases", () => {
    const steady = plain({ streams: [{ id: "s", burstsPerHour: 600, maxJobs: 1, kinds: [{ id: "k", share: 1, durationMs: { law: 2 * HOUR }, use: { law: 6 }, useOfLease: { law: 1.5 } }] }], horizonMs: 10 * MINUTE });
    const { score, jobs } = runLoad(steady);
    // Two leases of 4 fit in the capacity 10, and the two jobs use 12.
    const second = jobs.filter((each) => each.start !== null)[1]?.start as number;
    expect(jobs.filter((each) => each.start !== null)).toHaveLength(2);
    expect(score.overMs).toBeCloseTo(10 * MINUTE - second, 6);
    expect(score.unusedLease).toBeCloseTo(-0.5, 9);
    expect(score.finished).toBe(0);
    // Each other job waits to the end.
    expect(score.waitMaxMs).toBeCloseTo(10 * MINUTE - (jobs.find((each) => each.start === null)?.job.since as number), 6);
  });

  it("gives the same run with and without the prune of the old records", () => {
    for (const [kind, window] of [["stride", "windowMs"], ["multiqueue", "servedWindowMs"]] as const) {
      const definition = POLICIES.get(kind) as PolicyDefinition;
      // A definition with no `historyMs` keeps each record.
      const { historyMs: _historyMs, ...whole } = definition;
      const input = { ...load, resources: load.resources.map((each) => (each.id === "memory" ? { ...each, capacity: 5000 } : each)), policy: { kind, params: { [window]: 10 * MINUTE } } };
      expect(runLoad(input)).toEqual(runLoad(input, new Map([[kind, whole]])));
    }
  });
});

describe("the rules of a lease broker in a load", () => {
  // Two kinds on a machine of 10 units. A long job holds 8 units and uses 2 of them, and a short job needs 4 units.
  const long: LoadKind = { id: "long", share: 1, durationMs: { law: 30 * MINUTE }, use: { law: 2 }, useOfLease: { law: 0.25 } };
  const short: LoadKind = { id: "short", share: 3, durationMs: { law: MINUTE }, use: { law: 4 } };
  const machine = (kind: Partial<LoadKind> = {}, params: Readonly<Record<string, number | string>> = {}): LoadInput =>
    plain({ streams: [{ id: "s", burstsPerHour: 40, kinds: [long, { ...short, ...kind }] }], policy: { kind: "lease-queue", params }, horizonMs: 8 * HOUR, seed: 5, timeError: 0 });

  it("lends the room that the long jobs do not use, and the short jobs wait less", () => {
    const params = { loanMaxMs: 2 * MINUTE };
    const without = runLoad(machine({}, params));
    const run = runLoad(machine({ loanMs: 2 * MINUTE }, params));
    expect(without.score.loans).toBeUndefined();
    expect(run.score.loans?.given).toBeGreaterThan(10);
    expect(run.score.waitMeanMs).toBeLessThan(without.score.waitMeanMs * 0.8);
    expect(run.score.finished).toBeGreaterThan(without.score.finished);
    // The real use stays inside the capacity, because a loan is room that no job uses.
    expect(run.score.overMs).toBe(0);
    // With the default of the param, the policy gives no loan, and the run is the run with no such kind.
    const off = runLoad(machine({ loanMs: 2 * MINUTE }));
    expect(off.score).toEqual({ ...runLoad(machine()).score, loans: { given: 0, returned: 0, expired: 0, early: 0, lostMs: 0 } });
  });

  it("stops a job that is longer than its loan, and counts the time that the machine lost", () => {
    const run = runLoad(machine({ loanMs: 30_000 }, { loanMaxMs: MINUTE }));
    const loans = run.score.loans;
    expect(loans?.expired).toBeGreaterThan(0);
    expect(loans?.lostMs).toBeCloseTo(((loans?.expired ?? 0) * MINUTE) / 2, 3);
    expect((loans?.returned ?? 0) + (loans?.expired ?? 0) + (loans?.early ?? 0)).toBeLessThanOrEqual(loans?.given ?? 0);
    // The record of a stopped job has its last start, so each finished job has its full time.
    for (const { start, end, durationMs } of run.jobs) if (start !== null && end !== null) expect(end).toBeCloseTo(start + durationMs, 6);
  });

  it("starts a job in its reserve, above the capacity", () => {
    const without = runLoad(machine());
    const run = runLoad(machine({ reserve: 4 }));
    const waits = (each: typeof run): number => Math.max(...each.jobs.filter((record) => record.kind === "short").map((record) => (record.start ?? 8 * HOUR) - record.job.since));
    expect(waits(run)).toBeLessThan(waits(without));
    expect(run.samples.some((each) => each.held > each.capacity)).toBe(true);
    expect(without.samples.every((each) => each.held <= each.capacity)).toBe(true);
    // A reserve also lets a job above the capacity start.
    expect(runLoad(plain({}, { use: { law: 11 }, reserve: 1 })).score.refused).toBe(0);
  });

  it("gives a job a claim above its lease, inside the capacity", () => {
    const jobs = loadJobs(machine({ claimOfLease: { law: 2 } }));
    expect(jobs.filter((each) => each.kind === "short").every((each) => each.job.claim?.["memory"] === 8)).toBe(true);
    expect(jobs.filter((each) => each.kind === "long").every((each) => each.job.claim === undefined)).toBe(true);
    expect(loadJobs(machine({ claimOfLease: { law: 0.5 } })).find((each) => each.kind === "short")?.job.claim).toEqual({ memory: 4 });
    // A drawn claim changes no other number of the load.
    const drawn = loadJobs(machine({ claimOfLease: { law: { family: "lognormal", mu: 0.2, sigma: 0.5 } } }));
    expect(new Set(drawn.map((each) => each.job.claim?.["memory"])).size).toBeGreaterThan(2);
    expect(drawn.map(({ job: { claim: _claim, ...job }, ...rest }) => ({ ...rest, job }))).toEqual(loadJobs(machine()));
    // A claim above the capacity never fits.
    const refused = runLoad(machine({ claimOfLease: { law: 3 } }));
    expect(refused.score.refused).toBe(refused.jobs.filter((each) => each.kind === "short").length);
  });
});

describe("the compare of policies", () => {
  const busy = { ...load, resources: load.resources.map((each) => (each.id === "memory" ? { ...each, capacity: 5000 } : each)) };

  it("gives the score of each policy on the same jobs", () => {
    // The compare and the single run share the engine, so half an hour of jobs shows a difference between them. Each mutant of a policy starts this test.
    const input = { ...busy, horizonMs: HOUR / 2 };
    const rows = compareLoads(input, POLICY_LIST);
    expect(rows.map((row) => row.label)).toEqual(POLICY_LIST.map((each) => each.label));
    for (const [i, row] of rows.entries()) {
      const { policy, reservation } = POLICY_LIST[i] as LoadPolicy;
      expect(row.score).toEqual(runLoad({ ...input, policy, reservation: reservation ?? undefined }).score);
    }
    expect(new Set(rows.map((row) => row.score.jobs + row.score.refused)).size).toBe(1);
  });

  it("gives a longer mean wait to a strict order than to the shortest job first", () => {
    const compared = POLICY_LIST.filter((each) => ["strict", "shortest", "largest"].includes(each.label));
    expect(compared).toHaveLength(3);
    for (const seed of [1, 2, 3]) {
      const score = Object.fromEntries(compareLoads({ ...busy, seed }, compared).map((row) => [row.label, row.score]));
      expect(score["strict"]?.waitMeanMs).toBeGreaterThan(score["shortest"]?.waitMeanMs as number);
      expect(score["largest"]?.largeWaitMeanMs).toBeLessThan(score["shortest"]?.largeWaitMeanMs as number);
    }
  });

  it("takes the reservation of the input, and null for none", () => {
    const [own, none, plainRun] = compareLoads({ ...busy, reservation: { afterMs: 0 } }, [{ label: "own", policy: { kind: "fifo" } }, { label: "none", policy: { kind: "fifo" }, reservation: null }, { label: "strict", policy: { kind: "fifo" }, reservation: { afterMs: 0 } }]);
    expect(own?.score).toEqual(plainRun?.score);
    expect(none?.score).toEqual(runLoad(busy).score);
    expect(none?.score).not.toEqual(own?.score);
    expect(compareLoads(busy, [])).toEqual([]);
  });

  it("refuses two policies with one label and a bad policy", () => {
    expect(() => compareLoads(busy, [{ label: "a", policy: { kind: "fifo" } }, { label: "a", policy: { kind: "drf" } }])).toThrow("Two policies have the same label.");
    expect(() => compareLoads(busy, [{ label: "a", policy: { kind: "nope" } }])).toThrow(RangeError);
  });
});

describe("the problems of a load", () => {
  const stream = load.streams[0] as LoadInput["streams"][number];
  const kind = kinds[1] as LoadKind;
  const cases: [string, Partial<LoadInput>][] = [
    ["The measured resource disk is not in the list of resources.", { resource: "disk" }],
    ["The load needs a stream.", { streams: [] }],
    ["Two streams have the same id.", { streams: [stream, stream] }],
    ["A stream needs an id.", { streams: [{ ...stream, id: " " }] }],
    ["The stream burst needs a rate of 0 or more bursts in one hour.", { streams: [{ ...stream, burstsPerHour: -1 }] }],
    ["The stream burst needs a chance of one more job from 0 to below 1.", { streams: [{ ...stream, more: 1 }] }],
    ["The stream burst needs a largest burst of 1 or more jobs.", { streams: [{ ...stream, maxJobs: 0 }] }],
    ["The stream burst needs a time of 0 or more between two jobs.", { streams: [{ ...stream, gapMs: -1 }] }],
    ["The stream burst needs a kind with a share above 0, and no share below 0.", { streams: [{ ...stream, kinds: [{ ...kind, share: 0 }] }] }],
    ["The kind browser needs the unknown resource gpu.", { streams: [{ ...stream, kinds: [{ ...kind, needs: { gpu: { law: 1 } } }] }] }],
    ["The kind browser has a need of the measured resource memory. Its lease gives that need.", { streams: [{ ...stream, kinds: [{ ...kind, needs: { memory: { law: 1 } } }] }] }],
    ["The use of the kind browser has a bad law: -1 is not a finite number of 0 or more.", { streams: [{ ...stream, kinds: [{ ...kind, use: { law: -1 } }] }] }],
    ["The time of the kind browser needs a largest value that is not below its smallest value.", { streams: [{ ...stream, kinds: [{ ...kind, durationMs: { law: 1, min: 3, max: 2 } }] }] }],
    ["The use of the lease of the kind browser needs a smallest value of 0 or more.", { streams: [{ ...stream, kinds: [{ ...kind, useOfLease: { law: 1, min: -1 } }] }] }],
    ["The claim of the kind browser has a bad law: -1 is not a finite number of 0 or more.", { streams: [{ ...stream, kinds: [{ ...kind, claimOfLease: { law: -1 } }] }] }],
    ["The reserve of the kind browser is 0 or more.", { streams: [{ ...stream, kinds: [{ ...kind, reserve: -1 }] }] }],
    ["The time of a loan of the kind browser is above 0.", { streams: [{ ...stream, kinds: [{ ...kind, loanMs: 0 }] }] }],
    ["The step of a lease is above 0.", { lease: { step: 0 } }],
    ["The smallest lease is 0 or more.", { lease: { min: -1 } }],
    ["The error of the expected time is 0 or more.", { timeError: -1 }],
    ["Each priority is a finite number.", { priority: Number.NaN }],
    ["The chances of the priorities are 0 or more, and their sum is 1 at most.", { priorities: [{ priority: 1, chance: 0.6 }, { priority: 2, chance: 0.6 }] }],
    ["The lease of a large job is 0 or more.", { largeFrom: -1 }],
    ["Each capacity step needs a time and a capacity of 0 or more.", { capacitySteps: [{ at: 1, capacity: -1 }] }],
    ["The capacity steps are not in the order of their times.", { capacitySteps: [{ at: 2, capacity: 1 }, { at: 2, capacity: 3 }] }],
    ["The horizon needs a finite length above 0.", { horizonMs: 0 }],
    ["The time between two samples is above 0.", { sampleMs: 0 }],
    ["The run has more than 100000 samples.", { sampleMs: 1 }],
    ["The reservation rule needs a wait of 0 or more milliseconds.", { reservation: { afterMs: -1 } }],
  ];

  it.each(cases)("gives: %s", (problem, change) => {
    expect(loadProblems({ ...load, ...change })).toEqual([problem]);
    expect(() => runLoad({ ...load, ...change })).toThrow(problem);
    expect(() => loadJobs({ ...load, ...change })).toThrow(RangeError);
  });

  it("refuses a load with too many jobs, and an unknown policy", () => {
    expect(loadProblems({ ...load, streams: [{ ...stream, burstsPerHour: 60_000 }] })).toEqual(["The load expects 264434 jobs, and the limit is 100000."]);
    expect(loadProblems({ ...load, policy: { kind: "nope" } })).toHaveLength(1);
    expect(loadProblems({ ...load, tree: { queues: [], spill: null } })).toContain("The tree has no queue that holds jobs.");
    expect(loadProblems(load)).toEqual([]);
  });
});
