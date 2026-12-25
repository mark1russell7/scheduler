/**
 * The share policies of the scheduler engine. Each policy walks the tree of queues from the top level down to a queue
 * with jobs. On each level, its rule chooses one queue from the queues with a ready job below them.
 *
 * - `fair-share`: the lowest decayed usage per share goes first. The usage of a queue decays with a half-life.
 * - `stride`: the lowest pass goes first. The pass of a queue is its count of runs plus 1, per share.
 * - `lottery`: a seeded draw chooses the queue. The chance of a queue is in proportion to its share.
 * - `drf`: dominant resource fairness. The lowest dominant share per share goes first.
 *
 * Inside a queue, each policy starts the lowest priority number first, then the job that waits longest.
 * A job of the last tier of the tree starts only when no queue of the tree has a ready job.
 * A policy keeps no state between ticks. It reads its history from the running jobs and the ended records of the view.
 */
import { random } from "@mark1russell7/rigor-generators";
import type { SpaceParam } from "@mark1russell7/strategy-space";
import { withLastTier } from "../last-tier.ts";
import { queuePaths, type Job, type Queue } from "../model.ts";
import { NO_HISTORY, numberParam, type PolicyChoice, type PolicyDefinition, type PolicyParams, type PolicyView } from "../policy.ts";
import { lowestNumber } from "../rank.ts";
import { addTo, capacityOf, roomOf, type Amounts } from "../room.ts";

/** One day, in milliseconds. */
const DAY_MS = 86_400_000;

/** The largest time of a param: 365 days, in milliseconds. */
const YEAR_MS = 365 * DAY_MS;

/** One queue of a level, with the ready jobs below it. */
interface Branch {
  readonly queue: Queue;
  readonly jobs: readonly Job[];
}

/** This function chooses one branch of a level, and gives its index. The depth of the top level is 0. */
type Choose = (branches: readonly Branch[], depth: number) => number;

/** This function gives the weight of a queue: its share, or 0 for a share that is not a finite number above 0. */
function weightOf(queue: Queue): number {
  return typeof queue.share === "number" && Number.isFinite(queue.share) && queue.share > 0 ? queue.share : 0;
}

/**
 * This function walks the tree of queues from the top level. On each level, the rule chooses one queue with a ready job below it.
 * In the queue of the walk end, the lowest priority number starts first, then the job that waits longest, then the lower id.
 */
function walk(view: PolicyView, choose: Choose): PolicyChoice | null {
  const paths = queuePaths(view.tree);
  let jobs: readonly Job[] = view.ready.filter((job) => paths.has(job.queue));
  let queues: readonly Queue[] = view.tree.queues;
  for (let depth = 0; ; depth += 1) {
    // One pass over the jobs gives the jobs below each queue of the level, so the cost does not go up with the count of the queues.
    const lists = new Map<string | undefined, Job[]>();
    for (const job of jobs) {
      const id = paths.get(job.queue)?.[depth];
      const list = lists.get(id);
      if (list === undefined) lists.set(id, [job]);
      else list.push(job);
    }
    const branches = queues.flatMap((queue): Branch[] => {
      const below = lists.get(queue.id);
      return below === undefined ? [] : [{ queue, jobs: below }];
    });
    const branch = branches[choose(branches, depth)] ?? branches[0];
    if (branch === undefined) return null;
    if (branch.queue.queues === undefined) return lowestNumber(branch.jobs, (job) => job.priority);
    jobs = branch.jobs;
    queues = branch.queue.queues;
  }
}

/** The largest relative difference of two scores that is a tie. */
const TIE = 1e-12;

/** This function tells if the score `score` is below the score `than` by more than a tie. */
function below(score: number, than: number): boolean {
  return score < than && (than === Number.POSITIVE_INFINITY || than - score > TIE * Math.max(1, Math.abs(than)));
}

/**
 * This function gives a rule that chooses the queue with the lowest score. The score of a queue is its load plus `plus`, per share.
 * A queue with no weight has the score of infinity. A tie goes to the first queue of the level.
 */
function lowestScore(load: (queue: string, depth: number) => number, plus: number): Choose {
  return (branches, depth) => {
    let best = 0;
    let bestScore = Number.POSITIVE_INFINITY;
    branches.forEach((branch, index) => {
      const weight = weightOf(branch.queue);
      const score = weight > 0 ? (load(branch.queue.id, depth) + plus) / weight : Number.POSITIVE_INFINITY;
      if (index === 0 || below(score, bestScore)) {
        best = index;
        bestScore = score;
      }
    });
    return best;
  };
}

/** This function gives the sum of the values of the queues of jobs below the queue `id` of the level `depth`. */
function sumBelow(paths: ReadonlyMap<string, readonly string[]>, values: ReadonlyMap<string, number>, id: string, depth: number): number {
  let sum = 0;
  for (const [queue, value] of values) if (paths.get(queue)?.[depth] === id) sum += value;
  return sum;
}

/** This function adds a value to the entry of a key of a map. */
function add(values: Map<string, number>, key: string, value: number): void {
  values.set(key, (values.get(key) ?? 0) + value);
}

/**
 * The params of the fair-share policy.
 *
 * - `halfLifeMs`: the half-life of the usage. A run that ended one half-life ago counts for half of its time.
 */
const FAIR_SHARE_PARAMS: readonly SpaceParam[] = [{ name: "halfLifeMs", kind: "real", min: 1, max: YEAR_MS, default: DAY_MS, scale: "log" }];

/**
 * This function gives the decayed usage of one run from `start` to `end` at the time `now`, with the half-life `halfLifeMs`.
 * The usage is the integral of the decay over the run, per half-life over ln 2. The usage of a run with no end goes to 1.
 * The part of a run after `now` does not count.
 */
export function decayedUsage(start: number, end: number, now: number, halfLifeMs: number): number {
  const to = Math.min(end, now);
  const from = Math.min(start, to);
  if (!(to > from)) return 0;
  const rate = Math.LN2 / halfLifeMs;
  return Math.exp(-(now - to) * rate) * -Math.expm1(-(to - from) * rate);
}

/**
 * This function gives the next job of the fair-share policy. The load of a queue is its decayed usage plus its count of running jobs.
 * The usage counts each run of the queue: the running jobs, and each ended record, also of a run that stopped.
 */
function fairShare(view: PolicyView, params: PolicyParams): PolicyChoice | null {
  const halfLifeMs = numberParam(params, "halfLifeMs");
  const paths = queuePaths(view.tree);
  const load = new Map<string, number>();
  for (const run of view.running) add(load, run.job.queue, 1 + decayedUsage(run.start, view.now, view.now, halfLifeMs));
  for (const record of view.ended) add(load, record.queue, decayedUsage(record.start, record.end, view.now, halfLifeMs));
  return walk(view, lowestScore((id, depth) => sumBelow(paths, load, id, depth), 0));
}

/**
 * The fair-share policy with decayed usage. The queue with the lowest load per share starts the next job.
 *
 * - The load of a queue is its count of running jobs plus its decayed usage.
 * - The decayed usage is the time of its runs, with a weight that halves each `halfLifeMs`. One job with no end gives the usage 1.
 * - A queue of a tree has the sum of the loads of the queues below it.
 */
export const FAIR_SHARE_POLICY: PolicyDefinition = withLastTier({ kind: "fair-share", params: FAIR_SHARE_PARAMS, next: fairShare });

/**
 * The params of the stride policy.
 *
 * - `windowMs`: the window of the history. A run that ended in the window counts in the pass of its queue.
 */
const STRIDE_PARAMS: readonly SpaceParam[] = [{ name: "windowMs", kind: "real", min: 0, max: YEAR_MS, default: DAY_MS }];

/** This function gives the next job of the stride policy. The pass of a queue is its count of runs plus 1, per share. */
function stride(view: PolicyView, params: PolicyParams): PolicyChoice | null {
  const windowMs = numberParam(params, "windowMs");
  const paths = queuePaths(view.tree);
  const runs = new Map<string, number>();
  for (const run of view.running) add(runs, run.job.queue, 1);
  for (const record of view.ended) if (record.end > view.now - windowMs) add(runs, record.queue, 1);
  return walk(view, lowestScore((id, depth) => sumBelow(paths, runs, id, depth), 1));
}

/**
 * The stride policy. The queue with the lowest pass starts the next job. The stride of a queue is 1 per share.
 *
 * - The pass of a queue is its count of runs plus 1, times its stride. The policy reads the pass from the view, and keeps no state.
 * - The runs of a queue are its running jobs and its records that ended in the window `windowMs`.
 * - A queue of a tree has the sum of the runs of the queues below it.
 */
export const STRIDE_POLICY: PolicyDefinition = withLastTier({ kind: "stride", params: STRIDE_PARAMS, next: stride, historyMs: (params) => numberParam(params, "windowMs") });

/** This function gives the next job of the lottery policy. A seeded draw on each level chooses a queue by the weights of the shares. */
function lottery(view: PolicyView): PolicyChoice | null {
  const draw = random(view.seed);
  return walk(view, (branches) => {
    const weights = branches.map((branch) => weightOf(branch.queue));
    return weights.some((weight) => weight > 0) ? draw.weighted(weights) : 0;
  });
}

/**
 * The lottery policy. On each level, a draw from the seed of the view chooses a queue. The chance of a queue is its share
 * per the sum of the shares of the queues with ready jobs. The policy has no params.
 */
export const LOTTERY_POLICY: PolicyDefinition = withLastTier({ kind: "lottery", params: [], next: lottery, historyMs: NO_HISTORY });

/**
 * This function gives the next job of the dominant resource fairness policy. The amounts of a queue are the holds of the
 * running trees whose top job is in the queue. Its dominant share is its largest part of the capacity of a resource.
 */
function dominantResource(view: PolicyView): PolicyChoice | null {
  const capacity = capacityOf(view.resources);
  const room = roomOf(capacity, view.running.map((run) => run.job));
  const queueOf = new Map(view.running.map((run) => [run.job.id, run.job.queue]));
  const paths = queuePaths(view.tree);
  const holds = new Map<string, Record<string, number>>();
  for (const tree of room.trees) {
    const queue = queueOf.get(tree.root);
    if (queue === undefined) continue;
    const sum = holds.get(queue) ?? {};
    addTo(sum, tree.holds);
    holds.set(queue, sum);
  }
  const dominant = (id: string, depth: number): number => {
    const sum: Record<string, number> = {};
    for (const [queue, amounts] of holds) if (paths.get(queue)?.[depth] === id) addTo(sum, amounts);
    return dominantShare(sum, capacity);
  };
  return walk(view, lowestScore(dominant, 0));
}

/** This function gives the dominant share of amounts: the largest part of the capacity of a resource. A resource with no capacity does not count. */
function dominantShare(amounts: Amounts, capacity: Amounts): number {
  let share = 0;
  for (const [resource, amount] of Object.entries(amounts)) {
    const total = capacity[resource] ?? 0;
    if (total > 0) share = Math.max(share, amount / total);
  }
  return share;
}

/**
 * The dominant resource fairness policy, with weights. The queue with the lowest dominant share per share starts the next job.
 *
 * - The amounts of a queue are the holds of its running trees. The queue of a tree is the queue of its top job.
 * - The dominant share of a queue is its largest part of the capacity of one resource.
 * - A queue of a tree has the sum of the amounts of the queues below it. The policy has no params and reads no history.
 */
export const DRF_POLICY: PolicyDefinition = withLastTier({ kind: "drf", params: [], next: dominantResource, historyMs: NO_HISTORY });

/** The share policies, in the order of the registry of the package. */
export const SHARE_POLICIES: readonly PolicyDefinition[] = [FAIR_SHARE_POLICY, STRIDE_POLICY, LOTTERY_POLICY, DRF_POLICY];
