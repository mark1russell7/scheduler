/**
 * The flat form of the multiqueue policy: one list of queues, the candidates and the counts, with no state.
 *
 * A caller that keeps its own state uses this entry. The scheduler engine of the root entry uses the same rule on
 * each level of its tree of queues.
 */
import { shareOrder, shareProblems, shareTargets, type OverdueRule, type PickTier, type QueueShare } from "./kernel.ts";

export type { OverdueRule, PickTier, QueueShare };
export { multiqueueReplay } from "./replay.ts";
export type { HistoryJob, HistoryRun, HistoryStart, MultiqueueReplay, MultiqueueReplayInput, OpenWindow, ReplayedPick } from "./replay.ts";

/** One candidate: a piece of work that waits in a queue. */
export interface MultiqueueCandidate {
  /** The id of the candidate. */
  readonly ref: string;
  /** The id of the queue of the candidate. */
  readonly queue: string;
  /** The priority of the candidate. The value 0 comes first. */
  readonly priority: number;
  /** The repository of the candidate, or `null`. A candidate of a warm repository comes before an equal candidate. */
  readonly repo: string | null;
  /**
   * The affinity of the candidate: the part of its files that a recent run also needed, from 0 to 1. A candidate with no value has the affinity 0.
   * A larger affinity decides after the warm repository and before the age. An overdue candidate does not wait for it.
   */
  readonly affinity?: number | undefined;
  /** The time, in milliseconds, from which the candidate waits. */
  readonly since: number;
}

/** The input of the multiqueue policy. */
export interface MultiqueueInput {
  readonly queues: readonly QueueShare[];
  /** The queue that gets each unused share, or `null`. */
  readonly spill: string | null;
  /** The candidates. The policy leaves out a candidate of an unknown queue. */
  readonly candidates: readonly MultiqueueCandidate[];
  /**
   * With `true`, the order of the candidates is their rank, for example by their worth for each hour of work.
   * The rank then decides in a queue, after the overdue rule. It replaces the priority, the warm repository, the affinity and the age.
   */
  readonly ranked?: boolean | undefined;
  /** The count of the live claims of each queue: the candidates that workers have at the time of the picks. */
  readonly claims: Readonly<Record<string, number>>;
  /** The count of the picks of each queue in the window of the service. */
  readonly served?: Readonly<Record<string, number>> | undefined;
  /** The repositories that are warm. */
  readonly warm: readonly string[];
  /** The time of the picks, in milliseconds. */
  readonly now: number;
  /** The wait, in milliseconds, that adds one full worker to the score of a queue. The value 0 stops the aging. */
  readonly agingMs: number;
  /**
   * The tiers of the overdue rule. One tier is a list of one tier. With no tier, no candidate is overdue.
   * An overdue candidate goes before the other candidates of its priority, and does not go before a better priority.
   */
  readonly overdue?: OverdueRule | readonly OverdueRule[] | undefined;
}

/** One pick of the multiqueue policy, with the facts of its queue at the time of the pick. */
export interface MultiqueuePick {
  readonly candidate: MultiqueueCandidate;
  /** The target of the queue: its part of the workers, with the pick. */
  readonly target: number;
  /** The load of the queue before the pick: its claims, its served picks and its earlier picks of this call. */
  readonly load: number;
  /** The aging of the queue, from 0 to 1. */
  readonly aging: number;
  /** The rule that gave the pick. */
  readonly tier: PickTier;
}

/**
 * This function gives the problems of the queues. An empty list tells that the queues are good.
 *
 * @param queues - The queues and their shares.
 * @param spill - The id of the spill queue, or `null`.
 */
export function multiqueueProblems(queues: readonly QueueShare[], spill: string | null): string[] {
  return shareProblems(queues, spill);
}

/**
 * This function gives the target of each queue that has work: its part of the workers.
 * A queue with no work gives its unused part to the spill queue, else to the queues with work by their shares.
 *
 * @param queues - The queues and their shares.
 * @param spill - The id of the spill queue, or `null`.
 * @param claims - The count of the claims of each queue.
 * @param hasWork - The function that tells if a queue has a candidate.
 * @param workers - The count of the workers to divide.
 */
export function multiqueueTargets(
  queues: readonly QueueShare[],
  spill: string | null,
  claims: Readonly<Record<string, number>>,
  hasWork: (id: string) => boolean,
  workers: number,
): Map<string, number> {
  return shareTargets(queues, spill, claims, hasWork, workers);
}

/**
 * This function gives the picks of the multiqueue policy, in their order. Each pick counts as one more claim of its queue.
 *
 * @param input - The queues, the candidates and the counts.
 * @param limit - The largest count of picks. Without it, the function picks each candidate of a known queue.
 * @returns The picks. Each pick has the same candidate object as the input.
 */
export function multiqueueOrder(input: MultiqueueInput, limit: number = Number.POSITIVE_INFINITY): MultiqueuePick[] {
  const entries = input.candidates.map((candidate) => ({
    queue: candidate.queue,
    priority: candidate.priority,
    affinity: candidate.repo,
    overlap: candidate.affinity,
    since: candidate.since,
    candidate,
  }));
  const picks = shareOrder(
    {
      queues: input.queues,
      spill: input.spill,
      entries,
      ranked: input.ranked,
      running: input.claims,
      served: input.served,
      warm: input.warm,
      now: input.now,
      agingMs: input.agingMs,
      overdue: input.overdue,
    },
    limit,
  );
  return picks.map((pick) => ({ candidate: pick.entry.candidate, target: pick.target, load: pick.load, aging: pick.aging, tier: pick.tier }));
}

/** This function gives the next pick of the multiqueue policy, or `null` when no candidate of a known queue waits. */
export function multiqueuePick(input: MultiqueueInput): MultiqueuePick | null {
  return multiqueueOrder(input, 1)[0] ?? null;
}
