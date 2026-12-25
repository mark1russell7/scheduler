/**
 * The multiqueue policy of the scheduler engine: the share rule on each level of the tree of queues.
 */
import type { SpaceParam } from "@mark1russell7/strategy-space";
import { withLastTier } from "../last-tier.ts";
import { queuePaths, type Job, type Queue } from "../model.ts";
import { numberParam, type PickLevel, type PolicyChoice, type PolicyDefinition, type PolicyParams, type PolicyView } from "../policy.ts";
import { shareOrder, type OverdueRule, type ShareEntry } from "./kernel.ts";

/** One day, in milliseconds. */
const DAY_MS = 86_400_000;

/** The largest time of a param: 365 days, in milliseconds. */
const YEAR_MS = 365 * DAY_MS;

/**
 * The params of the multiqueue policy.
 *
 * - `agingMs`: the wait that adds one full worker to the score of a queue. The value 0 stops the aging.
 * - `servedWindowMs`: the window of the memory of the service. A run that ended in the window counts in the load of its queue.
 * - `overdue`: with `true`, a job that waited too long goes before the other jobs of its priority, also over the shares.
 * - `overdueAfterMs`: the wait after which a job is overdue. The value 0 makes the priorities of the rule urgent.
 * - `overdueMaxPriority`: the largest priority number of the overdue rule.
 * - `urgent`: with `true`, each job of a priority up to `urgentMaxPriority` is overdue at once. It goes before each job of a worse priority, also over the shares.
 * - `urgentMaxPriority`: the largest priority number that is urgent.
 */
export const MULTIQUEUE_PARAMS: readonly SpaceParam[] = [
  { name: "agingMs", kind: "real", min: 0, max: YEAR_MS, default: DAY_MS },
  { name: "servedWindowMs", kind: "real", min: 0, max: YEAR_MS, default: DAY_MS },
  { name: "overdue", kind: "bool", default: false },
  { name: "overdueAfterMs", kind: "real", min: 0, max: YEAR_MS, default: DAY_MS, when: { param: "overdue", in: [true] } },
  { name: "overdueMaxPriority", kind: "int", min: 0, max: 100, default: 1, when: { param: "overdue", in: [true] } },
  { name: "urgent", kind: "bool", default: false },
  { name: "urgentMaxPriority", kind: "int", min: 0, max: 100, default: 0, when: { param: "urgent", in: [true] } },
];

/** This function gives the count of the paths below each queue of one level. */
function countAt(paths: readonly (readonly string[])[], depth: number): Record<string, number> {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const id = path[depth];
    if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return Object.fromEntries(counts);
}

/** One ready job for the share rule. The field `queue` is the queue of the job on the level that the rule reads. */
interface JobEntry extends ShareEntry {
  readonly job: Job;
}

/** This function gives the next job of the multiqueue policy. It applies the share rule from the top level down to a queue that holds jobs. */
function next(view: PolicyView, params: PolicyParams): PolicyChoice | null {
  const agingMs = numberParam(params, "agingMs");
  const windowMs = numberParam(params, "servedWindowMs");
  // The tiers of the overdue rule: the tier of the param `overdue`, and the urgent tier with the wait 0.
  const overdue: OverdueRule[] = [];
  if (params["overdue"] === true) overdue.push({ afterMs: numberParam(params, "overdueAfterMs"), maxPriority: numberParam(params, "overdueMaxPriority") });
  if (params["urgent"] === true) overdue.push({ afterMs: 0, maxPriority: numberParam(params, "urgentMaxPriority") });
  const paths = queuePaths(view.tree);
  // A long queue goes through these lists at each pick, so each list comes from one loop.
  const pathsOf = (ids: Iterable<string>): (readonly string[])[] => {
    const list: (readonly string[])[] = [];
    for (const id of ids) {
      const path = paths.get(id);
      if (path !== undefined) list.push(path);
    }
    return list;
  };
  let waiting = view.ready;
  let running = pathsOf(view.running.map((run) => run.job.queue));
  let served = pathsOf(view.ended.filter((record) => record.end > view.now - windowMs).map((record) => record.queue));
  let queues: readonly Queue[] = view.tree.queues;
  let spill = view.tree.spill;
  const levels: PickLevel[] = [];
  for (let depth = 0; ; depth += 1) {
    const entries: JobEntry[] = [];
    for (const job of waiting) {
      const queue = paths.get(job.queue)?.[depth];
      if (queue !== undefined) entries.push({ queue, priority: job.priority, affinity: job.affinity, since: job.since, job });
    }
    const input = { queues, spill, entries, running: countAt(running, depth), served: countAt(served, depth), warm: view.warm, now: view.now, agingMs, overdue };
    const pick = shareOrder(input, 1)[0];
    if (pick === undefined) return null;
    const id = pick.entry.queue;
    levels.push({ queue: id, target: pick.target, load: pick.load, aging: pick.aging, ...(pick.tier === "share" ? {} : { tier: pick.tier }) });
    const child = queues.find((queue) => queue.id === id);
    if (child?.queues === undefined) return { job: pick.entry.job.id, levels };
    const below = (path: readonly string[]): boolean => path[depth] === id;
    waiting = waiting.filter((job) => paths.get(job.queue)?.[depth] === id);
    running = running.filter(below);
    served = served.filter(below);
    queues = child.queues;
    spill = child.spill ?? null;
  }
}

/**
 * The multiqueue policy. Each queue has a share of the workers, and the queue furthest below its target gets the next pick.
 *
 * - The load of a queue is the count of its running jobs and of its runs that ended in the window of the service.
 * - A queue with no job that can start gives its unused part to its spill queue, else to the other queues by their shares.
 * - In a tree, the policy applies the rule on each level, from the top level down to a queue that holds jobs.
 * - In a queue, the order is the priority, then an overdue job, then a warm affinity key, then the oldest job.
 * - Across the queues, an overdue first job gets the next pick, also over the shares. The best priority goes first.
 * - With the param `urgent`, each job of a priority up to `urgentMaxPriority` is overdue at once.
 * - While a queue with the flag `first` has a job that can start, only the queues of its level with the flag compete.
 * - A job of the last tier of the tree starts only when no queue of the tree gives a pick.
 */
export const MULTIQUEUE_POLICY: PolicyDefinition = withLastTier({ kind: "multiqueue", params: MULTIQUEUE_PARAMS, next, historyMs: (params) => numberParam(params, "servedWindowMs") });
