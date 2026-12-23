/**
 * The last tier of a tree of queues. The jobs of the queue `tree.last` start only when no other queue gives a pick.
 *
 * - In the last tier, the first ready job of the state starts. The tier has no share, no aging and no overdue rule.
 * - Its jobs do not count in the load or the target of another queue, because the queue is not in the list of the tree.
 * - Each policy that reads the tree has this tier. A policy that does not read the tree picks from all jobs, also from this queue.
 */
import type { PolicyDefinition } from "./policy.ts";

/** This function gives a policy that picks from the last tier when the policy `definition` gives no job. Such a pick has no levels. */
export function withLastTier(definition: PolicyDefinition): PolicyDefinition {
  return {
    ...definition,
    next: (view, params) => {
      const choice = definition.next(view, params);
      const last = view.tree.last ?? null;
      if (choice !== null || last === null) return choice;
      const job = view.ready.find((each) => each.queue === last);
      return job === undefined ? null : { job: job.id };
    },
  };
}
