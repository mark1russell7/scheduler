/**
 * The state-order policies of the scheduler engine. In a tie, the order of the waiting jobs of the state decides.
 *
 * - `priority-order`: the lowest priority number first, with no aging.
 * - `score-order`: the highest `score` first, for example one of the scores of `SCENARIO_SCORES`.
 * - `due-order`: the earliest `deadline` first, then the lowest priority number.
 *
 * A host that keeps its jobs in an order of its own uses these policies. The single-queue policies decide a tie by the wait and the id.
 * Each policy reads the ready jobs as one queue. It does not read the tree or the shares of the queues.
 */
import type { Job } from "../model.ts";
import { NO_HISTORY, type PolicyChoice, type PolicyDefinition, type PolicyView } from "../policy.ts";

/** This function gives the first job with the lowest rank. A rank is a list of numbers. In a full tie, the earlier job of the list stays. */
function firstLowest(ready: readonly Job[], rank: (job: Job) => readonly number[]): PolicyChoice | null {
  let best: { readonly job: Job; readonly rank: readonly number[] } | undefined;
  for (const job of ready) {
    const value = rank(job);
    const at = best === undefined ? 0 : value.findIndex((part, index) => part !== best?.rank[index]);
    if (best === undefined || (at >= 0 && (value[at] ?? 0) < (best.rank[at] ?? 0))) best = { job, rank: value };
  }
  return best === undefined ? null : { job: best.job.id };
}

/** The priority policy in the order of the state. The lowest priority number starts first. A job of a low priority can wait without end. */
export const PRIORITY_ORDER_POLICY: PolicyDefinition = { kind: "priority-order", params: [], next: (view: PolicyView) => firstLowest(view.ready, (job) => [job.priority]), historyMs: NO_HISTORY };

/** The score policy in the order of the state. The highest `score` starts first. A job with no score comes after each job with a score. */
export const SCORE_ORDER_POLICY: PolicyDefinition = {
  kind: "score-order",
  params: [],
  next: (view: PolicyView) => firstLowest(view.ready, (job) => (job.score === undefined ? [1, 0] : [0, -job.score])),
  historyMs: NO_HISTORY,
};

/** The due-time policy in the order of the state. The earliest `deadline` starts first, then the lowest priority number. A job with no due time comes last. */
export const DUE_ORDER_POLICY: PolicyDefinition = {
  kind: "due-order",
  params: [],
  next: (view: PolicyView) => firstLowest(view.ready, (job) => (job.deadline === undefined ? [1, 0, job.priority] : [0, job.deadline, job.priority])),
  historyMs: NO_HISTORY,
};

/** The state-order policies, in the order of the registry of the package. */
export const STATE_ORDER_POLICIES: readonly PolicyDefinition[] = [PRIORITY_ORDER_POLICY, SCORE_ORDER_POLICY, DUE_ORDER_POLICY];
