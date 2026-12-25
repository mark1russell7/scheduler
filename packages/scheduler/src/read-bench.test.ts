/**
 * The tests of the bench of the changed inputs: its seeded load, the two ways to answer a read, and the gates of the gain and of the growth law.
 * The records of these tests are fixtures, so no test reads a clock.
 */
import { describe, expect, it } from "vitest";
import { GAIN_LIMIT, GAIN_POLICIES, GROWTH_LAW, GROWTH_POLICIES, GROWTH_SIZES, gainRead, growthRead, parseReadCase, readCase, type GainRecord, type GrowthRecord } from "../bench/read-gate.ts";
import { readWork } from "../bench/read-work.ts";
import { READ_DAYS, READ_JOBS, READ_RUNS, READ_VARIANTS, readLoad, withoutEdges } from "../bench/variant-loads.ts";
import { simulationProblems } from "./simulate/index.ts";

const ROUNDS = 6;

/** This function gives the pairs of a gain. Arm `b` takes `factor` times the time of arm `a`. */
function pairs(factor: (policy: string) => number, answer: (policy: string) => string | undefined = () => "same"): GainRecord[] {
  return GAIN_POLICIES.flatMap((policy, p) =>
    Array.from({ length: ROUNDS }, (_, round): GainRecord => {
      const a = 900 + ((round * 7 + p * 3) % 5);
      const own = answer(policy);
      const fields = { a: { extra: { answer: "same" } }, b: own === undefined ? {} : { extra: { answer: own } } };
      return { case: readCase(READ_JOBS, policy), round, first: round % 2 === 0 ? "a" : "b", a, b: a * factor(policy), fields };
    }),
  );
}
const aa = pairs(() => 1);

/** This function gives the times of the growth law. The time at a count of jobs is `law` of the count. */
function times(law: (jobs: number, policy: string) => number, sizes: readonly number[] = GROWTH_SIZES): GrowthRecord[] {
  return GROWTH_POLICIES.flatMap((policy) =>
    sizes.flatMap((jobs) => Array.from({ length: ROUNDS }, (_, round): GrowthRecord => ({ case: readCase(jobs, policy), round, ms: law(jobs, policy) * (1 + 0.01 * ((round * 3) % 5)) }))),
  );
}

describe("the load of the changed inputs", () => {
  it("has the size of a read of a live queue, and each input is good", () => {
    const { input, jobs } = readLoad();
    expect([input.jobs.length, input.runs, input.horizonDays, jobs.length]).toEqual([READ_JOBS, READ_RUNS, READ_DAYS, READ_VARIANTS]);
    expect([READ_JOBS, READ_RUNS, READ_DAYS, READ_VARIANTS + 1]).toEqual([445, 30, 30, 13]);
    for (const each of [input, ...jobs.map((job) => withoutEdges(input, job))]) expect(simulationProblems(each)).toEqual([]);
    for (const job of jobs) expect(withoutEdges(input, job).speedups?.length).toBeLessThan(input.speedups?.length ?? 0);
  });

  it("gives the same input for the same seed, and another input for another seed", () => {
    expect(readLoad()).toEqual(readLoad());
    expect(readLoad({ seed: 1 })).not.toEqual(readLoad());
  });

  it("has the same answer in the two ways, and an edge of a job changes the answer", () => {
    for (const policy of GAIN_POLICIES) {
      const load = readLoad({ jobs: 60, runs: 2, variants: 4, policy });
      const answer = readWork("shared", load)();
      expect(answer, policy).toEqual(readWork("reference", load)());
      expect(answer).toHaveLength(5);
      expect(new Set(answer).size, policy).toBeGreaterThan(1);
    }
  });
});

describe("the gate of the gain", () => {
  it("passes a read that is more than five times faster with the same answers", () => {
    expect(GAIN_LIMIT).toBe(1 / 5);
    const read = gainRead({ gain: pairs(() => 0.1), aa });
    expect(read.outcome).toBe("pass");
    expect(read.cases.map((item) => item.case)).toEqual([...GAIN_POLICIES.map((policy) => `gain ${policy}`), ...GAIN_POLICIES.map((policy) => `answers ${policy}`)]);
  });

  it("blocks a read that is only four times faster, also for one policy", () => {
    expect(gainRead({ gain: pairs(() => 0.25), aa }).outcome).toBe("block");
    const read = gainRead({ gain: pairs((policy) => (policy === "drf" ? 0.25 : 0.1)), aa });
    expect(read.outcome).toBe("block");
    expect(read.cases.filter((item) => item.outcome === "beyond").map((item) => item.case)).toEqual(["gain drf"]);
  });

  it("blocks a fast read with another answer", () => {
    const read = gainRead({ gain: pairs(() => 0.1, (policy) => (policy === "fifo" ? "other" : "same")), aa });
    expect(read.outcome).toBe("block");
    expect(read.cases.filter((item) => item.outcome === "beyond").map((item) => item.case)).toEqual(["answers fifo"]);
  });

  it("gives no read without an answer, without a policy, without the A/A pairs and without records", () => {
    const fast = pairs(() => 0.1);
    expect(gainRead({ gain: pairs(() => 0.1, (policy) => (policy === "fifo" ? undefined : "same")), aa }).outcome).toBe("no read");
    expect(gainRead({ gain: fast.filter((record) => !record.case.endsWith("/drf")), aa }).outcome).toBe("no read");
    expect(gainRead({ gain: fast, aa: [] }).outcome).toBe("no read");
    expect(gainRead({ gain: [], aa: [] }).outcome).toBe("no read");
  });
});

describe("the gate of the growth law", () => {
  const cases = GROWTH_POLICIES.flatMap((policy) => [`growth ${policy} 100 to 10000`, `growth ${policy} 1000 to 10000`]);
  const beyond = (law: (jobs: number, policy: string) => number): string[] => growthRead(times(law)).cases.filter((item) => item.outcome === "beyond").map((item) => item.case);

  it("passes a time that grows less than the law, also with a large first step", () => {
    expect([...new Set(GROWTH_LAW.flatMap((span) => [span.from, span.to]))].sort((a, b) => a - b)).toEqual([...GROWTH_SIZES]);
    expect(GROWTH_SIZES).toEqual([100, 1000, 10_000]);
    const read = growthRead(times((jobs) => jobs ** 0.7));
    expect([read.outcome, read.cases.map((item) => item.case)]).toEqual(["pass", cases]);
    expect(growthRead(times((jobs) => ({ 100: 1, 1000: 14, 10_000: 25 })[jobs] ?? 0)).outcome).toBe("pass");
  });

  it("blocks a time that grows as the square, and each span blocks alone", () => {
    expect(beyond((jobs) => jobs ** 2)).toEqual(cases);
    // Only the full range: 50 times more, but 5 times more in the last step.
    expect(beyond((jobs, policy) => (policy === "multiqueue" ? ({ 100: 1, 1000: 10, 10_000: 50 })[jobs] ?? 0 : jobs ** 0.7))).toEqual(["growth multiqueue 100 to 10000"]);
    // Only the last step: 12 times more, but 24 times more in the full range.
    expect(beyond((jobs, policy) => (policy === "fair-share" ? ({ 100: 1, 1000: 2, 10_000: 24 })[jobs] ?? 0 : jobs ** 0.7))).toEqual(["growth fair-share 1000 to 10000"]);
  });

  it("gives no pass without each count of jobs, but it blocks on the counts that it has", () => {
    expect(growthRead(times((jobs) => jobs ** 0.7, [100, 1000])).outcome).toBe("no read");
    expect(growthRead(times((jobs) => jobs ** 0.7, [100, 10_000])).outcome).toBe("no read");
    expect(growthRead(times((jobs) => jobs ** 2, [1000, 10_000])).outcome).toBe("block");
    expect(growthRead(times((jobs) => jobs, [100])).outcome).toBe("no read");
    expect(growthRead([]).outcome).toBe("no read");
  });
});

describe("the id of a case", () => {
  it("has the count of the jobs and the policy", () => {
    expect(parseReadCase(readCase(445, "strict-priority"))).toEqual({ jobs: 445, policy: "strict-priority" });
    for (const id of ["fifo", "/fifo", "445/", "x/fifo"]) expect(() => parseReadCase(id)).toThrow(RangeError);
  });
});
