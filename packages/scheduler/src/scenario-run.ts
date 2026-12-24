/**
 * The bridge from the policy of a scenario to the policies of the engine. Thus a scenario runs with `forwardRun`, and a host keeps no second plan.
 */
import type { Queue, QueueTree } from "./model.ts";
import type { PolicySpec } from "./policy.ts";
import type { ScenarioPolicy } from "./scenario-policy.ts";

const HOUR_MS = 3_600_000;

/** The window of the service of the scenario policy `fair-share`: one day, in milliseconds. */
const FAIR_WINDOW_MS = 24 * HOUR_MS;

/** The policy of the engine and the tree of queues for the policy of a scenario. */
export interface ScenarioRun {
  readonly policy: PolicySpec;
  readonly tree: QueueTree;
}

/** This function gives the number of a param of a scenario policy in milliseconds. The param is in hours. */
function hours(policy: ScenarioPolicy, name: string): number {
  const value = policy.params[name];
  if (typeof value !== "number") throw new RangeError(`The policy ${policy.id} has no number for the param ${name}.`);
  return value * HOUR_MS;
}

/** This function gives a level of queues with the share 1 for each queue, in the order of the ids. No level has a spill queue or a first queue. */
function equalShares(queues: readonly Queue[]): Queue[] {
  return [...queues]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((queue) => (queue.queues === undefined ? { id: queue.id, share: 1 } : { id: queue.id, share: 1, queues: equalShares(queue.queues) }));
}

/**
 * This function gives the policy of the engine and the tree of queues for the policy of a scenario.
 *
 * - `multiqueue`: the policy `multiqueue` with the aging and the window of the params. The tree does not change.
 * - `fair-share`: the policy `multiqueue` with no aging and a window of one day, on a tree with equal shares and no spill queue.
 * - `priority`: the policy `priority-order`.
 * - `due-date`: the policy `due-order`. It reads the `deadline` of each job.
 * - `cost-of-delay` and `worth-per-token`: the policy `score-order`. The caller puts one score of `SCENARIO_SCORES` in the `score` of each job.
 *
 * The names `cost-of-delay` and `worth-per-token` do not tell the formula of the score. The function `scenarioScore` has one id for each formula.
 *
 * @throws RangeError when a param of the policy has no number
 */
export function scenarioRun(policy: ScenarioPolicy, tree: QueueTree): ScenarioRun {
  switch (policy.id) {
    case "multiqueue":
      return { policy: { kind: "multiqueue", params: { agingMs: hours(policy, "agingHours"), servedWindowMs: hours(policy, "windowHours") } }, tree };
    case "fair-share":
      return { policy: { kind: "multiqueue", params: { agingMs: 0, servedWindowMs: FAIR_WINDOW_MS } }, tree: { ...tree, queues: equalShares(tree.queues), spill: null } };
    case "priority":
      return { policy: { kind: "priority-order" }, tree };
    case "due-date":
      return { policy: { kind: "due-order" }, tree };
    case "cost-of-delay":
    case "worth-per-token":
      return { policy: { kind: "score-order" }, tree };
  }
}
