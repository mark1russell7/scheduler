/**
 * The rank of a job for the policies of the package. A rank is a list of numbers, and the lower rank comes first.
 * The `since` of the job is the last number of each rank, and the id of the job decides a full tie.
 */
import type { Job } from "./model.ts";
import type { PolicyChoice } from "./policy.ts";

/** The rank of a job: a list of numbers. The policy compares two ranks number by number, and the lower rank comes first. */
export type Rank = readonly number[];

/** This function compares two numbers. A result below 0 puts `a` first. */
function order(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * This function compares the job `a` of the rank `left` with the job `b` of the rank `right`. A result below 0 puts `a` first.
 * With equal ranks, the older `since` goes first, and then the lower id. The function makes no list, because a pick compares each ready job.
 */
function compare(left: Rank, a: Job, right: Rank, b: Job): number {
  for (let index = 0; index < left.length; index += 1) {
    const one = left[index] ?? 0;
    const other = right[index] ?? 0;
    if (one !== other) return order(one, other);
  }
  if (a.since !== b.since) return order(a.since, b.since);
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** This function tells if the job `a` goes before the job `b` of the same rank: the older `since` first, and then the lower id. */
function goesBefore(a: Job, b: Job): boolean {
  return a.since === b.since ? a.id < b.id : a.since < b.since;
}

/**
 * This function gives the ready job with the lowest number, or `null` when no job is ready. With equal numbers, the older `since` goes
 * first, and then the lower id. It gives the pick of `lowest` for a rank of one number, but it makes no list for a job.
 */
export function lowestNumber(ready: readonly Job[], rank: (job: Job) => number): PolicyChoice | null {
  let best: Job | undefined;
  let bestRank = 0;
  for (const job of ready) {
    const value = rank(job);
    if (best !== undefined && !(value === bestRank ? goesBefore(job, best) : value < bestRank)) continue;
    best = job;
    bestRank = value;
  }
  return best === undefined ? null : { job: best.id };
}

/**
 * This function gives the ready job with the lowest rank, or `null` when no job is ready.
 * The `since` of the job is the last number of each rank, and the id of the job decides a full tie.
 */
export function lowest(ready: readonly Job[], rank: (job: Job) => Rank): PolicyChoice | null {
  let best: { readonly job: Job; readonly rank: Rank } | undefined;
  for (const job of ready) {
    const value = rank(job);
    if (best === undefined || compare(value, job, best.rank, best.job) < 0) best = { job, rank: value };
  }
  return best === undefined ? null : { job: best.job.id };
}

/** This function gives the jobs in the order of their ranks, from the lowest rank. It does not change its input. */
export function ranked(jobs: readonly Job[], rank: (job: Job) => Rank): Job[] {
  return jobs
    .map((job) => ({ job, rank: rank(job) }))
    .sort((a, b) => compare(a.rank, a.job, b.rank, b.job))
    .map((item) => item.job);
}
