import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Job } from "./model.ts";
import { lowest, lowestNumber } from "./rank.ts";

const jobArb = fc.record({ since: fc.nat(2), rank: fc.nat(2) });

/** This function gives the jobs of a list of facts. The ids do not have the order of the list. */
function jobsOf(facts: readonly { readonly since: number }[]): Job[] {
  return facts.map(({ since }, index) => ({ id: `job-${(index * 7) % 10}-${index}`, queue: "a", needs: {}, since }) as Job);
}

describe("the ready job with the lowest number", () => {
  it("is the job of the rank with one number, also with equal numbers and equal times", () => {
    fc.assert(
      fc.property(fc.array(jobArb, { maxLength: 12 }), (facts) => {
        const jobs = jobsOf(facts);
        const ranks = new Map(jobs.map((job, index) => [job.id, facts[index]?.rank ?? 0]));
        const rank = (job: Job): number => ranks.get(job.id) ?? 0;
        expect(lowestNumber(jobs, rank)).toEqual(lowest(jobs, (job) => [rank(job)]));
      }),
      { numRuns: 500 },
    );
  });

  it("is null with no ready job, and it asks for the rank of each job one time", () => {
    expect(lowestNumber([], () => 0)).toBeNull();
    let asked = 0;
    lowestNumber(jobsOf([{ since: 1 }, { since: 0 }, { since: 2 }]), () => (asked += 1));
    expect(asked).toBe(3);
  });
});
