/**
 * The rank of a job for the policies of the package. A rank is a list of numbers, and the lower rank comes first.
 * The `since` of the job is the last number of each rank, and the id of the job decides a full tie.
 */
import type { Job } from "./model.ts";
import type { PolicyChoice } from "./policy.ts";

/** The rank of a job: a list of numbers. The policy compares two ranks number by number, and the lower rank comes first. */
export type Rank = readonly number[];

/** This function tells if the rank `a` of the job `aId` comes before the rank `b` of the job `bId`. Equal ranks go to the lower id. */
function before(a: Rank, aId: string, b: Rank, bId: string): boolean {
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left < right;
  }
  return aId < bId;
}

/**
 * This function gives the ready job with the lowest rank, or `null` when no job is ready.
 * The `since` of the job is the last number of each rank, and the id of the job decides a full tie.
 */
export function lowest(ready: readonly Job[], rank: (job: Job) => Rank): PolicyChoice | null {
  let best: { readonly job: Job; readonly rank: Rank } | undefined;
  for (const job of ready) {
    const value = [...rank(job), job.since];
    if (best === undefined || before(value, job.id, best.rank, best.job.id)) best = { job, rank: value };
  }
  return best === undefined ? null : { job: best.job.id };
}

/** This function gives the jobs in the order of their ranks, from the lowest rank. It does not change its input. */
export function ranked(jobs: readonly Job[], rank: (job: Job) => Rank): Job[] {
  return jobs
    .map((job) => ({ job, rank: [...rank(job), job.since] }))
    .sort((a, b) => {
      if (before(a.rank, a.job.id, b.rank, b.job.id)) return -1;
      return before(b.rank, b.job.id, a.rank, a.job.id) ? 1 : 0;
    })
    .map((item) => item.job);
}
