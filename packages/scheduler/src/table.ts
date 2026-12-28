/**
 * The replay table: the forward run of each policy on one input, with the waits of the jobs and the use of each resource.
 *
 * Each row comes from the same jobs, sizes and horizon, so the rows compare the policies only. A search over policies
 * and a simulator can read the rows, because a row is plain data.
 */
import { mean, quantileSorted, sorted } from "@mark1russell7/rigor-statistics";
import { forwardRun, type ForwardInput, type ForwardRun } from "./forward.ts";
import type { Job } from "./model.ts";
import { POLICIES } from "./policies.ts";
import type { PolicyRegistry, PolicySpec } from "./policy.ts";
import { capacityOf, roomOf, type Amounts } from "./room.ts";

/**
 * The waits of the jobs of a run, in milliseconds. The wait of a job starts at its `since`, or at the end of its last
 * dependency when that end is later. The wait of a nested job does not start before its parent. The wait ends at the start of the job.
 *
 * A job that can start but gets no pick waits to the end of the horizon. Thus a policy that holds a job back does not
 * hide its wait. A job with a dependency that does not end before the horizon has no wait. A nested job whose parent does not start has none too.
 */
export interface WaitSummary {
  /** The count of the jobs with a wait. */
  readonly count: number;
  readonly mean: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
}

/** One row of the replay table: one policy on the input. */
export interface PolicyRow {
  readonly policy: PolicySpec;
  /** The count of the jobs that start before the end of the horizon. */
  readonly started: number;
  /** The count of the jobs that do not start. */
  readonly unplanned: number;
  /** The waits of the jobs, or `null` when no job has a wait. */
  readonly waits: WaitSummary | null;
  /** The time from the start of the run to the last planned end of a job, in milliseconds, and not more than the horizon. */
  readonly spanMs: number;
  /**
   * The use of each resource, by id: the part of its capacity that the jobs hold, as a mean over the span of the row.
   * A resource with the capacity 0 and a run with the span 0 have the use 0.
   */
  readonly use: Readonly<Record<string, number>>;
}

/** This function gives the waits of a run, one for each job that can start before the end of the horizon. */
function waitsOf(input: ForwardInput, run: ForwardRun): number[] {
  const ends = new Map([...Object.entries(input.outside ?? {}), ...Object.entries(run.ends)]);
  for (const record of input.state.ended) if (record.done) ends.set(record.id, record.end);
  const starts = new Map([...input.state.running.map(({ job, start }) => [job.id, start] as const), ...run.picks.map((pick) => [pick.job, pick.start] as const)]);
  const parentAt = (job: Job): number => (job.parent === undefined ? undefined : starts.get(job.parent)) ?? Number.NEGATIVE_INFINITY;
  const readyAt = (job: Job): number => Math.max(job.since, parentAt(job), ...job.deps.map((dep) => ends.get(dep) ?? Number.NEGATIVE_INFINITY));
  const stops = new Map(run.picks.map((pick) => [pick.job, pick.start]));
  for (const each of run.unplanned) if (each.reason.kind === "horizon") stops.set(each.job, run.horizonEnd);
  return input.state.waiting.flatMap((job) => {
    const stop = stops.get(job.id);
    return stop === undefined ? [] : [Math.max(0, stop - readyAt(job))];
  });
}

/** One job of a run with the time that it holds its needs, in milliseconds. */
interface Hold {
  readonly job: Job;
  readonly start: number;
  readonly end: number;
}

/**
 * This function gives the sum of the held amount times the time of each resource, for a run with nested jobs.
 * A nested job takes the unused needs of its parent first, so the room of the tick gives the held amounts between two times.
 */
function treeTotals(held: readonly Hold[], capacity: Amounts): Record<string, number> {
  const totals: Record<string, number> = {};
  const times = [...new Set(held.flatMap(({ start, end }) => [start, end]))].sort((a, b) => a - b);
  for (const [index, from] of times.entries()) {
    const to = times[index + 1];
    if (to === undefined) break;
    const { used } = roomOf(capacity, held.filter(({ start, end }) => start <= from && end >= to).map(({ job }) => job));
    for (const [id, amount] of Object.entries(used)) totals[id] = (totals[id] ?? 0) + amount * (to - from);
  }
  return totals;
}

/** This function gives the span of a run, and the mean use of each resource over the span. */
function useOf(input: ForwardInput, run: ForwardRun): Pick<PolicyRow, "spanMs" | "use"> {
  const jobs = new Map([...input.state.waiting, ...input.state.running.map(({ job }) => job)].map((job) => [job.id, job]));
  // A job that a loan stopped held its needs up to the stop. Its next pick holds them again.
  const stopped = run.stopped ?? [];
  const lost = new Set(stopped.map((stop) => stop.job));
  const held: Hold[] = [
    ...input.state.running.filter(({ job }) => !lost.has(job.id)).map(({ job }) => ({ job, start: input.start, end: run.ends[job.id] ?? run.horizonEnd })),
    ...[...stopped.map((stop) => ({ ...stop, start: Math.max(stop.start, input.start) })), ...run.picks].flatMap((pick) => {
      const job = jobs.get(pick.job);
      return job === undefined ? [] : [{ job, start: pick.start, end: pick.end }];
    }),
  ].map(({ job, start, end }) => ({ job, start, end: Math.max(start, Math.min(end, run.horizonEnd)) }));
  const spanMs = held.reduce((last, { end }) => Math.max(last, end), input.start) - input.start;
  const trees = held.some(({ job }) => job.parent !== undefined) ? treeTotals(held, capacityOf(input.state.resources)) : null;
  const use = input.state.resources.map(({ id, capacity }): [string, number] => {
    const total = trees !== null ? (trees[id] ?? 0) : held.reduce((sum, { job, start, end }) => sum + (job.needs[id] ?? 0) * (end - start), 0);
    return [id, capacity === 0 || spanMs === 0 ? 0 : total / (capacity * spanMs)];
  });
  return { spanMs, use: Object.fromEntries(use) };
}

/** This function gives the summary of a list of waits, or `null` for an empty list. */
function summaryOf(waits: readonly number[]): WaitSummary | null {
  if (waits.length === 0) return null;
  const order = sorted(waits);
  return { count: order.length, mean: mean(order), p50: quantileSorted(order, 0.5), p95: quantileSorted(order, 0.95), max: quantileSorted(order, 1) };
}

/**
 * This function runs each policy on one input with `forwardRun`, and gives one row for each policy, in the order of the list.
 * It is pure: the same input gives the same rows.
 *
 * In a recorded queue, each job came at its own time. Give each request an end in `outside`, and let the job depend on it.
 * Then the job can start only from the time of its request.
 *
 * @param input - The input of the runs. The policy of each row replaces the policy of the input.
 * @param policies - The policies of the rows.
 * @param registry - The definitions of the policies. The default has the policies of the package. Add a hybrid policy with `policyRegistry`.
 * @throws RangeError when the input or a policy has a problem
 */
export function policyTable(input: Omit<ForwardInput, "policy">, policies: readonly PolicySpec[], registry: PolicyRegistry = POLICIES): PolicyRow[] {
  return policies.map((policy) => {
    const full: ForwardInput = { ...input, policy };
    const run = forwardRun(full, registry);
    return { policy, started: run.picks.length, unplanned: run.unplanned.length, waits: summaryOf(waitsOf(full, run)), ...useOf(full, run) };
  });
}
