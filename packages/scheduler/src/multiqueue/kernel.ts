/**
 * The share rule of one level of queues. Each queue has a share of the workers. The queue that is furthest below its
 * target gets the next pick.
 *
 * - In a queue, the order is the priority, then an overdue entry, then a warm affinity key, then the larger overlap, then the oldest entry.
 * - An overdue entry goes before the other entries of its priority. It does not go before an entry of a better priority.
 * - Across the queues, an overdue first entry gets the next pick, also over the shares. The best priority goes first.
 * - With a rank, the order of the input replaces the affinity key, the overlap and the age. The overdue rule still goes first.
 *
 * The rule has no clock and no state. Each fact is in its input, so the same input gives the same picks.
 */

/** One queue of a level and its share of the workers. */
export interface QueueShare {
  readonly id: string;
  /** The weight of the queue, above 0. A queue with the share 2 gets two times the workers of a queue with the share 1. */
  readonly share: number;
  /**
   * With `true`, the queue goes first. While a first queue of a level has an entry, only the first queues compete.
   * They also go before an overdue entry of another queue. The other queues then count as queues with no work.
   */
  readonly first?: boolean | undefined;
}

/** The facts of one entry that the share rule reads. */
export interface ShareEntry {
  /** The id of the queue of the entry. */
  readonly queue: string;
  /** The priority of the entry. The value 0 comes first. */
  readonly priority: number;
  /** The affinity key of the entry, or `null`. An entry with a warm key comes before an equal entry with a cold key. */
  readonly affinity: string | null;
  /**
   * The part of the files of the entry that a recent run also needed, from 0 to 1. An entry with no value has the overlap 0.
   * It decides after the affinity key and before the age. Thus an entry with no overlap waits only until it is overdue.
   */
  readonly overlap?: number | undefined;
  /** The time, in milliseconds, from which the entry waits. */
  readonly since: number;
}

/**
 * One tier of the rule of the entries that waited too long. An entry is overdue when one tier of the rule holds it.
 *
 * - An overdue entry goes before the other entries of its priority in its queue.
 * - Across the queues, an overdue first entry gets the next pick, also over the shares.
 * - A tier with `afterMs: 0` makes its priorities urgent: each entry of such a priority is overdue at once.
 */
export interface OverdueRule {
  /** The wait, in milliseconds, after which an entry is overdue. */
  readonly afterMs: number;
  /** The largest priority number of the tier. The value 1 applies the tier to the priorities 0 and 1. */
  readonly maxPriority: number;
}

/** The input of the share rule of one level. */
export interface ShareInput<E extends ShareEntry> {
  readonly queues: readonly QueueShare[];
  /** The queue that gets each unused share, or `null`. With `null`, the queues with entries get it by their shares. */
  readonly spill: string | null;
  /** The entries that wait. The rule leaves out an entry of an unknown queue. The order of the list decides the last tie. */
  readonly entries: readonly E[];
  /**
   * With `true`, the order of the entries is their rank, and the best entry is the first entry of the list.
   *
   * - The rank decides in a queue. An entry of a worse priority goes first when its rank is better.
   * - The overdue entries, and each entry of a better priority than one of them, still go before the other entries of the queue.
   */
  readonly ranked?: boolean | undefined;
  /** The count of the running entries of each queue. */
  readonly running: Readonly<Record<string, number>>;
  /** The count of the picks of each queue in the window of the service. It is the memory of the rule. */
  readonly served?: Readonly<Record<string, number>> | undefined;
  /** The affinity keys that are warm. */
  readonly warm: readonly string[];
  /** The time of the picks, in milliseconds. */
  readonly now: number;
  /** The wait, in milliseconds, that adds one full worker to the score of a queue. The value 0 stops the aging. */
  readonly agingMs: number;
  /** The tiers of the overdue rule. One tier is a list of one tier. With no tier, no entry is overdue. */
  readonly overdue?: OverdueRule | readonly OverdueRule[] | undefined;
}

/**
 * The rule that gave a pick:
 *
 * - `urgent`: a tier of the overdue rule with the wait 0 holds the entry.
 * - `overdue`: only a tier with a longer wait holds the entry.
 * - `share`: the shares and the aging gave the pick.
 */
export type PickTier = "urgent" | "overdue" | "share";

/** One pick of the share rule, with the facts of its queue at the time of the pick. */
export interface SharePick<E> {
  readonly entry: E;
  /** The target of the queue: its part of the workers, with the pick. */
  readonly target: number;
  /** The load of the queue before the pick: its running entries, its served picks and its earlier picks of this call. */
  readonly load: number;
  /** The aging of the queue, from 0 to 1. */
  readonly aging: number;
  /** The rule that gave the pick. */
  readonly tier: PickTier;
}

/** The largest difference of two scores that is a tie. */
const TIE = 1e-9;

/** This function gives the own value of a key of a record. A name of `Object.prototype` is not a key of the record. */
function own(record: Readonly<Record<string, number>> | undefined, key: string): number | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * This function gives the problems of the queues of one level. An empty list tells that the queues are good.
 *
 * @param queues - The queues of the level.
 * @param spill - The id of the spill queue, or `null`.
 */
export function shareProblems(queues: readonly QueueShare[], spill: string | null): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const queue of queues) {
    if (typeof queue.id !== "string" || queue.id.trim() === "") problems.push("A queue needs an id.");
    else if (seen.has(queue.id)) problems.push(`The queue ${queue.id} is in the list two times.`);
    seen.add(queue.id);
    if (typeof queue.share !== "number" || !Number.isFinite(queue.share) || queue.share <= 0) problems.push(`The queue ${queue.id} needs a share above 0.`);
    if (queue.first !== undefined && typeof queue.first !== "boolean") problems.push(`The queue ${queue.id} has a flag first that is not true or false.`);
  }
  if (spill !== null && !seen.has(spill)) problems.push(`The spill queue ${spill} is not in the list of queues.`);
  return problems;
}

/**
 * This function gives the target of each queue that has work: its part of the workers.
 *
 * - A queue with no work gives its unused part to the spill queue.
 * - When the spill queue has no work, the queues with work get that part by their shares.
 * - A queue with no work keeps the part that its running entries use.
 *
 * @param queues - The queues of the level.
 * @param spill - The id of the spill queue, or `null`.
 * @param running - The load of each queue.
 * @param hasWork - The function that tells if a queue has an entry that waits.
 * @param workers - The count of the workers to divide.
 * @returns The target of each queue that has work, in the order of the queues.
 */
export function shareTargets(
  queues: readonly QueueShare[],
  spill: string | null,
  running: Readonly<Record<string, number>>,
  hasWork: (id: string) => boolean,
  workers: number,
): Map<string, number> {
  const total = queues.reduce((sum, queue) => sum + queue.share, 0);
  const out = new Map<string, number>();
  if (total <= 0) return out;
  let unused = 0;
  for (const queue of queues) {
    const target = (queue.share / total) * workers;
    if (hasWork(queue.id)) out.set(queue.id, target);
    else unused += Math.max(0, target - (own(running, queue.id) ?? 0));
  }
  if (unused > 0 && out.size > 0) {
    if (spill !== null && out.has(spill)) out.set(spill, (out.get(spill) ?? 0) + unused);
    else {
      const working = queues.filter((queue) => out.has(queue.id));
      const weight = working.reduce((sum, queue) => sum + queue.share, 0);
      for (const queue of working) out.set(queue.id, (out.get(queue.id) ?? 0) + (unused * queue.share) / weight);
    }
  }
  return out;
}

/** This function gives the tiers of an overdue rule as a list. One tier is a list of one tier. */
function overdueTiers(rule: OverdueRule | readonly OverdueRule[] | undefined): readonly OverdueRule[] {
  if (rule === undefined) return [];
  return "afterMs" in rule ? [rule] : rule;
}

/** One entry of a queue, with the facts that its order reads. */
interface Queued<E> {
  readonly entry: E;
  /** The place of the entry in the input. With a rank, a smaller place is a better rank. */
  readonly index: number;
  /** With `true`, the entry is overdue. */
  readonly late: boolean;
  /** The value 1 for an entry with a warm affinity key, else 0. */
  readonly warm: number;
}

/** The entries of one queue that wait, and the time of the oldest one. */
interface Line<E> {
  readonly items: Queued<E>[];
  oldest: number;
}

/**
 * This function compares two entries of one queue. A result below 0 puts `a` first.
 *
 * - The priority comes first. Thus an overdue entry does not go before an entry of a better priority.
 * - In one priority, an overdue entry goes first, and the oldest overdue entry goes before the others.
 * - Then the order is a warm affinity key, the larger overlap, the oldest entry and the order of the input.
 */
function inQueueOrder<E extends ShareEntry>(a: Queued<E>, b: Queued<E>): number {
  return (
    a.entry.priority - b.entry.priority ||
    Number(b.late) - Number(a.late) ||
    (a.late ? a.entry.since - b.entry.since : 0) ||
    b.warm - a.warm ||
    (b.entry.overlap ?? 0) - (a.entry.overlap ?? 0) ||
    a.entry.since - b.entry.since ||
    a.index - b.index
  );
}

/**
 * This function gives the order of the entries of one queue when the input has a rank.
 *
 * - The overdue entries and each entry of a better priority than one of them go first, by the priority, the overdue rule and the rank.
 * - The other entries go by the rank only.
 */
function inRankOrder<E extends ShareEntry>(items: readonly Queued<E>[]): (a: Queued<E>, b: Queued<E>) => number {
  const worst = items.reduce((max, item) => (item.late ? Math.max(max, item.entry.priority) : max), Number.NEGATIVE_INFINITY);
  const held = (item: Queued<E>): boolean => item.late || item.entry.priority < worst;
  return (a, b) =>
    Number(held(b)) - Number(held(a)) ||
    (held(a) ? a.entry.priority - b.entry.priority || Number(b.late) - Number(a.late) : 0) ||
    a.index - b.index;
}

/** This function gives the time of the oldest entry of a list. */
function oldestOf<E extends ShareEntry>(items: readonly Queued<E>[]): number {
  return items.reduce((min, { entry }) => Math.min(min, entry.since), Number.POSITIVE_INFINITY);
}

/**
 * This function gives the picks of one level of queues, in their order.
 *
 * - The load of a queue is the sum of its running entries, its served picks and its earlier picks of this call.
 * - Each pick goes to the queue with the largest score: its target less its load, plus its aging.
 * - The aging of a queue grows with the wait of its oldest entry, up to one full worker after `agingMs`.
 * - A tie of the scores goes to the queue with the larger aging, then to the first queue of the list.
 * - An entry is overdue when one tier of the overdue rule holds it.
 * - While a queue with the flag `first` has an entry, only the queues with the flag compete. The loads of all queues still count.
 * - When the first entry of a queue is overdue, an overdue first entry gets the pick, also over the shares.
 * - Of the overdue first entries, the best priority goes first, then the oldest entry. The score decides the last tie.
 * - With `ranked`, the place in the input replaces the age in these two rules. In a queue, it also replaces the affinity key and the overlap.
 *
 * @param input - The queues, the entries and the counts.
 * @param limit - The largest count of picks. Without it, the function picks each entry of a known queue.
 * @returns The picks. Each pick has the same entry object as the input.
 */
export function shareOrder<E extends ShareEntry>(input: ShareInput<E>, limit: number = Number.POSITIVE_INFINITY): SharePick<E>[] {
  const warm = new Set(input.warm);
  const tiers = overdueTiers(input.overdue);
  const holds = (tier: OverdueRule, entry: E): boolean => entry.priority <= tier.maxPriority && input.now - entry.since >= tier.afterMs;
  const late = (entry: E): boolean => {
    for (const tier of tiers) if (holds(tier, entry)) return true;
    return false;
  };
  const tierOf = (entry: E): PickTier => (tiers.some((tier) => tier.afterMs === 0 && holds(tier, entry)) ? "urgent" : "overdue");
  const ranked = input.ranked === true;
  // The value that orders two overdue first entries of one priority. The smallest value goes first.
  const placeOf = (item: Queued<E>): number => (ranked ? item.index : item.entry.since);
  const isWarm = (entry: E): number => Number(entry.affinity !== null && warm.has(entry.affinity));
  const lists = new Map<string, Line<E>>();
  for (const queue of input.queues) lists.set(queue.id, { items: [], oldest: Number.POSITIVE_INFINITY });
  // One pick needs only the first entry of each queue. One look at each entry finds it, so a long queue needs no sort.
  const onlyFirstEntry = limit <= 1 && !ranked;
  input.entries.forEach((entry, index) => {
    const line = lists.get(entry.queue);
    if (line === undefined) return;
    line.oldest = Math.min(line.oldest, entry.since);
    const item = { entry, index, late: late(entry), warm: isWarm(entry) };
    const head = line.items[0];
    if (!onlyFirstEntry || head === undefined) line.items.push(item);
    else if (inQueueOrder(item, head) < 0) line.items[0] = item;
  });
  if (!onlyFirstEntry) for (const { items } of lists.values()) items.sort(ranked ? inRankOrder(items) : inQueueOrder);
  // A record with no prototype: a queue can have each id, also a name of Object.prototype.
  const loads = Object.create(null) as Record<string, number>;
  for (const queue of input.queues) loads[queue.id] = Math.max(0, own(input.running, queue.id) ?? 0) + Math.max(0, own(input.served, queue.id) ?? 0);
  let workers = Object.values(loads).reduce((sum, n) => sum + n, 0);
  const picks: SharePick<E>[] = [];
  const waits = (id: string): boolean => (lists.get(id)?.items.length ?? 0) > 0;
  const firstQueues = new Set(input.queues.filter((queue) => queue.first === true).map((queue) => queue.id));
  while (picks.length < limit) {
    // While a first queue has an entry, only the first queues compete.
    const onlyFirst = [...firstQueues].some(waits);
    const hasWork = (id: string): boolean => waits(id) && (!onlyFirst || firstQueues.has(id));
    const target = shareTargets(input.queues, input.spill, loads, hasWork, workers + 1);
    let best: { id: string; score: number; aging: number } | null = null;
    // An overdue first entry of a queue gets the next pick. Of these entries, the best priority goes first, then the oldest, or the best rank.
    let first: Queued<E> | null = null;
    for (const queue of input.queues) {
      const head = hasWork(queue.id) ? lists.get(queue.id)?.items[0] : undefined;
      if (head === undefined || !head.late) continue;
      const { priority } = head.entry;
      if (first === null || priority < first.entry.priority || (priority === first.entry.priority && placeOf(head) < placeOf(first))) first = head;
    }
    for (const queue of input.queues) {
      const line = lists.get(queue.id);
      const head = hasWork(queue.id) ? line?.items[0] : undefined;
      if (line === undefined || head === undefined) continue;
      // With an overdue first entry, only the queues whose overdue first entry has the same priority and age (or rank) compete.
      if (first !== null && !(head.late && head.entry.priority === first.entry.priority && placeOf(head) === placeOf(first))) continue;
      const aging = input.agingMs > 0 ? Math.min(1, Math.max(0, input.now - line.oldest) / input.agingMs) : 0;
      const score = (target.get(queue.id) ?? 0) - (loads[queue.id] ?? 0) + aging;
      if (best === null || score > best.score + TIE || (Math.abs(score - best.score) <= TIE && aging > best.aging)) best = { id: queue.id, score, aging };
    }
    if (best === null) break;
    const line = lists.get(best.id);
    const entry = line?.items.shift()?.entry;
    if (line === undefined || entry === undefined) break;
    if (entry.since === line.oldest) line.oldest = oldestOf(line.items);
    picks.push({ entry, target: target.get(best.id) ?? 0, load: loads[best.id] ?? 0, aging: best.aging, tier: first === null ? "share" : tierOf(entry) });
    loads[best.id] = (loads[best.id] ?? 0) + 1;
    workers += 1;
  }
  return picks;
}
