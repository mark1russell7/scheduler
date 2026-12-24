/**
 * The rank of a job for the policies of the package. A rank is a list of numbers, and the lower rank comes first.
 * The `since` of the job is the last number of each rank, and the id of the job decides a full tie.
 */
import type { Job } from "./model.ts";
import type { PolicyChoice } from "./policy.ts";

/** The rank of a job: a list of numbers. The policy compares two ranks number by number, and the lower rank comes first. */
export type Rank = readonly number[];

/** This function compares the rank `a` of the job `aId` with the rank `b` of the job `bId`. A result below 0 puts `a` first. Equal ranks go to the lower id. */
function compare(a: Rank, aId: string, b: Rank, bId: string): number {
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left < right ? -1 : left > right ? 1 : 0;
  }
  return aId < bId ? -1 : aId > bId ? 1 : 0;
}

/**
 * This function gives the ready job with the lowest rank, or `null` when no job is ready.
 * The `since` of the job is the last number of each rank, and the id of the job decides a full tie.
 */
export function lowest(ready: readonly Job[], rank: (job: Job) => Rank): PolicyChoice | null {
  let best: { readonly job: Job; readonly rank: Rank } | undefined;
  for (const job of ready) {
    const value = [...rank(job), job.since];
    if (best === undefined || compare(value, job.id, best.rank, best.job.id) < 0) best = { job, rank: value };
  }
  return best === undefined ? null : { job: best.job.id };
}

/** This function gives the jobs in the order of their ranks, from the lowest rank. It does not change its input. */
export function ranked(jobs: readonly Job[], rank: (job: Job) => Rank): Job[] {
  return jobs
    .map((job) => ({ job, rank: [...rank(job), job.since] }))
    .sort((a, b) => compare(a.rank, a.job.id, b.rank, b.job.id))
    .map((item) => item.job);
}
