/**
 * The prune of the ended records of a state. A service runs for months, and each end adds a record. This part removes the
 * old records that no later tick reads, so the state keeps its size and the picks stay the same.
 */
import { POLICIES } from "./policies.ts";
import { historyOf, resolvePolicy, type PolicyRegistry, type PolicySpec } from "./policy.ts";
import { applyEvent, type FactEvent } from "./replay.ts";
import type { SchedulerState } from "./model.ts";

/** The input of `pruneEnded`. */
export interface PruneInput {
  /** The state with the ended records. */
  readonly state: SchedulerState;
  /** The policy of the later ticks. Its window decides which records are old. */
  readonly policy: PolicySpec;
  /** The time of the prune, in milliseconds. */
  readonly now: number;
  /** The ids of the jobs that keep their records, for example the dependencies of a job that comes later. */
  readonly keep?: readonly string[] | undefined;
}

/** The result of `pruneEnded`. */
export interface Pruned {
  /** The event of the prune, for the history of the service. It is `null` when no record goes. */
  readonly event: Extract<FactEvent, { readonly type: "prune" }> | null;
  /** The count of the removed records. */
  readonly removed: number;
  /** The state after the prune. With no event, it is the state of the input. */
  readonly state: SchedulerState;
}

/**
 * This function gives the time for which a policy reads an ended record after its end, in milliseconds. A policy that reads
 * no window has the time 0. The time is infinite for a policy that reads all records, and for a policy whose definition has no `historyMs`.
 *
 * @param policy - The policy as data.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @throws RangeError when the policy has a problem
 */
export function policyHistoryMs(policy: PolicySpec, registry: PolicyRegistry = POLICIES): number {
  return historyOf(resolvePolicy(policy, registry));
}

/**
 * This function removes the ended records that no later tick of the policy reads. A later tick then gives the same picks as without the prune.
 *
 * - A record stays while the window of the policy holds its end.
 * - The record of a complete job stays while a job of the state depends on it.
 * - The records of a job that waits or runs stay, because some policies read the time of its earlier starts.
 * - The records of the jobs of `keep` stay.
 * - A policy that reads all records, for example `fair-share`, gives no event. A host can prune such a state with its own `prune` event.
 *
 * @param input - The state, the policy, the time and the jobs that keep their records.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @throws RangeError when the policy or the time has a problem
 */
export function pruneEnded(input: PruneInput, registry: PolicyRegistry = POLICIES): Pruned {
  const { state, policy, now, keep } = input;
  const before = now - policyHistoryMs(policy, registry);
  if (before === Number.NEGATIVE_INFINITY) return { event: null, removed: 0, state };
  const event = { type: "prune" as const, at: now, before, ...(keep === undefined || keep.length === 0 ? {} : { keep: [...keep] }) };
  const next = applyEvent(state, event);
  const removed = state.ended.length - next.ended.length;
  return removed === 0 ? { event: null, removed, state } : { event, removed, state: next };
}
