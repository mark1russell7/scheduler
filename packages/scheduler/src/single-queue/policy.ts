/**
 * The single-queue policies of the scheduler engine.
 *
 * - `fifo`: first in, first out.
 * - `strict-priority`: strict priority with aging.
 * - `shortest-job`: the shortest job first.
 * - `shortest-remaining`: the shortest remaining time.
 * - `earliest-deadline`: the earliest deadline first.
 *
 * The rules of each policy:
 *
 * - Each policy reads the jobs of `view.ready` as one queue. It does not read the tree or the shares of the queues.
 * - Each policy gives the job with the lowest rank. A tie goes to the earlier `since`, and then to the lower id.
 * - Thus the same view gives the same pick, and a replay gives the same picks.
 * - No policy stops a running job. The tick has no preemption.
 */
import type { SpaceParam } from "@mark1russell7/strategy-space";
import type { EndedJob } from "../model.ts";
import { NO_HISTORY, numberParam, type PolicyChoice, type PolicyDefinition, type PolicyParams, type PolicyView } from "../policy.ts";
import { lowest, lowestNumber } from "../rank.ts";
import { sizeQuantile, sizeRemaining, type JobSize } from "../size.ts";

/** One day, in milliseconds. */
const DAY_MS = 86_400_000;

/** The largest time of a param: 365 days, in milliseconds. */
const YEAR_MS = 365 * DAY_MS;

/**
 * The first-in-first-out policy. The job that waits longest starts first. The wait starts at `since`.
 * A tie goes to the lower id. The policy has no params.
 */
export const FIFO_POLICY: PolicyDefinition = { kind: "fifo", params: [], next: (view: PolicyView): PolicyChoice | null => lowestNumber(view.ready, () => 0), historyMs: NO_HISTORY };

/**
 * The params of the strict priority policy.
 *
 * - `agingMs`: the wait that lowers the priority number of a job by 1. A job of priority `p` ranks before each new job of
 *   priority `q` after a wait of `(p - q) * agingMs`. Thus no job waits without end.
 */
const STRICT_PRIORITY_PARAMS: readonly SpaceParam[] = [{ name: "agingMs", kind: "real", min: 1, max: YEAR_MS, default: DAY_MS, scale: "log" }];

/** This function gives the next job of the strict priority policy: the lowest priority number less the aging of the wait. */
function strictPriority(view: PolicyView, params: PolicyParams): PolicyChoice | null {
  const agingMs = numberParam(params, "agingMs");
  return lowestNumber(view.ready, (job) => job.priority - Math.max(0, view.now - job.since) / agingMs);
}

/**
 * The strict priority policy with aging. The job with the lowest priority number starts first. Each wait of `agingMs`
 * lowers the number of a job by 1, so an old job of a low priority gets its start.
 */
export const STRICT_PRIORITY_POLICY: PolicyDefinition = { kind: "strict-priority", params: STRICT_PRIORITY_PARAMS, next: strictPriority, historyMs: NO_HISTORY };

/**
 * The params of the estimate of a size.
 *
 * - `estimate`: `median` reads the median of the law of the size. `quantile` reads the quantile `p`.
 * - `p`: the probability of the quantile, from 0.01 to 0.99. A high value prefers the jobs with a short tail.
 */
export const ESTIMATE_PARAMS: readonly SpaceParam[] = [
  { name: "estimate", kind: "enum", values: ["median", "quantile"], default: "median" },
  { name: "p", kind: "real", min: 0.01, max: 0.99, default: 0.9, when: { param: "estimate", in: ["quantile"] } },
];

/** This function gives the probability of the estimate of a size. The median has the probability 0.5. */
export function probabilityOf(params: PolicyParams): number {
  return params["estimate"] === "quantile" ? numberParam(params, "p") : 0.5;
}

/**
 * This function gives the next job of the shortest-job policy: the job with the smallest estimate of its size.
 * The seed of the view fixes each range parameter of a law, so the jobs of one pick have the same draw.
 */
function shortestJob(view: PolicyView, params: PolicyParams): PolicyChoice | null {
  const p = probabilityOf(params);
  // The jobs of one class share one law object, and one pick has one seed. Thus the pick calculates the estimate of each law one time.
  const estimates = new Map<JobSize, number>();
  return lowestNumber(view.ready, ({ size }) => {
    if (typeof size === "number") return size;
    let estimate = estimates.get(size);
    if (estimate === undefined) estimates.set(size, (estimate = sizeQuantile(size, p, view.seed)));
    return estimate;
  });
}

/** The shortest-job-first policy. The job with the smallest estimate of its size starts first. The estimate is a quantile of the law of the size. */
export const SHORTEST_JOB_POLICY: PolicyDefinition = { kind: "shortest-job", params: ESTIMATE_PARAMS, next: shortestJob, historyMs: NO_HISTORY };

/** The param `unitMs`: the milliseconds of one unit of size. The default is 1: a size is in milliseconds. */
export const UNIT_PARAM: SpaceParam = { name: "unitMs", kind: "real", min: 0.001, max: DAY_MS, default: 1, scale: "log" };

/** The params of the shortest remaining time policy: the params of the estimate, and the unit of the sizes (`unitMs`). */
const SHORTEST_REMAINING_PARAMS: readonly SpaceParam[] = [...ESTIMATE_PARAMS, UNIT_PARAM];

/** This function gives the time of the earlier starts that stopped, by the id of the job. Such a job went back to its queue. */
export function doneTimes(ended: readonly EndedJob[]): Map<string, number> {
  const done = new Map<string, number>();
  for (const record of ended) if (!record.done) done.set(record.id, (done.get(record.id) ?? 0) + Math.max(0, record.end - record.start));
  return done;
}

/**
 * This function gives the next job of the shortest remaining time policy. It is the job with the smallest estimate of the rest of its size.
 * The done part of a job is the time of its earlier starts that stopped, in units of size.
 */
function shortestRemaining(view: PolicyView, params: PolicyParams): PolicyChoice | null {
  const p = probabilityOf(params);
  const unitMs = numberParam(params, "unitMs");
  const done = doneTimes(view.ended);
  return lowestNumber(view.ready, (job) => sizeRemaining(job.size, (done.get(job.id) ?? 0) / unitMs, p, view.seed));
}

/**
 * The shortest remaining time policy. The job with the smallest estimate of the rest of its size starts first.
 * A job that started before and went back to its queue has a smaller rest. The policy does not stop a running job.
 */
export const SHORTEST_REMAINING_POLICY: PolicyDefinition = { kind: "shortest-remaining", params: SHORTEST_REMAINING_PARAMS, next: shortestRemaining, historyMs: NO_HISTORY };

/** This function gives the next job of the earliest deadline policy. A job with no deadline comes after each job with a deadline. */
function earliestDeadline(view: PolicyView): PolicyChoice | null {
  return lowest(view.ready, (job) => (job.deadline === undefined ? [1, 0] : [0, job.deadline]));
}

/**
 * The earliest-deadline-first policy. The job with the earliest `deadline` starts first. The jobs with no deadline come
 * after them, in the order of first in first out. The policy has no params.
 */
export const EARLIEST_DEADLINE_POLICY: PolicyDefinition = { kind: "earliest-deadline", params: [], next: earliestDeadline, historyMs: NO_HISTORY };

/** The single-queue policies, in the order of the registry of the package. */
export const SINGLE_QUEUE_POLICIES: readonly PolicyDefinition[] = [FIFO_POLICY, STRICT_PRIORITY_POLICY, SHORTEST_JOB_POLICY, SHORTEST_REMAINING_POLICY, EARLIEST_DEADLINE_POLICY];
