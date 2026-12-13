/**
 * The tick of the scheduler: one pure function from a state, a policy and a time to the picks and the next state.
 */
import { deriveSeed } from "@mark1russell7/rigor-generators";
import type { Job, RunningJob, SchedulerState } from "./model.ts";
import { capacityOf, freeOf, roomOf, startFacts, type StartFacts } from "./room.ts";
import { POLICIES } from "./policies.ts";
import { resolvePolicy, type PickLevel, type PolicyRegistry, type PolicySpec, type PolicyView, type ResolvedPolicy } from "./policy.ts";

/** One pick: a job that a tick started. */
export interface JobPick {
  /** The number of the tick, from 0. */
  readonly tick: number;
  /** The time of the tick, in milliseconds. */
  readonly at: number;
  /** The id of the job. */
  readonly job: string;
  /** The id of the queue of the job. */
  readonly queue: string;
  /** The facts of each level of the tree, from the top level to the queue of the job. A policy can give an empty list. */
  readonly levels: readonly PickLevel[];
}

/** The result of a tick or of a replay: the picks in their order, and the state after them. */
export interface TickResult {
  readonly picks: readonly JobPick[];
  readonly state: SchedulerState;
}

/**
 * This function gives the time at which each complete job ended. The ends of the jobs outside the state come first,
 * and a record of the state replaces such an end.
 */
function doneTimes(state: SchedulerState, outside?: ReadonlyMap<string, number>): Map<string, number> {
  const done = new Map<string, number>(outside);
  for (const record of state.ended) if (record.done) done.set(record.id, record.end);
  return done;
}

/**
 * This function gives the waiting jobs whose dependencies are complete at `now`, with the later `since` of each.
 *
 * @param outside - The end of each job outside the state, by id. A dependency on such a job is complete at its end.
 */
export function openJobs(state: SchedulerState, now: number, outside?: ReadonlyMap<string, number>): Job[] {
  const done = doneTimes(state, outside);
  const ready: Job[] = [];
  for (const job of state.waiting) {
    let since = job.since;
    let open = false;
    for (const dep of job.deps) {
      const end = done.get(dep);
      if (end === undefined || end > now) open = true;
      else if (end > since) since = end;
    }
    if (!open) ready.push(since === job.since ? job : { ...job, since });
  }
  return ready;
}

/**
 * This function gives the jobs of a state whose dependencies are complete and whose parent runs, in the order of the state.
 * The `since` of a job with dependencies is the later of its own `since` and the end of its last dependency.
 * A dependency that ends after `now` is not complete at `now`.
 * The function does not examine the needs. `tick` also holds a job whose needs do not fit or break the safe order.
 *
 * @param now - The time of the read. The default is the end of time: each complete record counts.
 */
export function readyJobs(state: SchedulerState, now: number = Number.POSITIVE_INFINITY): Job[] {
  const running = new Set(state.running.map((run) => run.job.id));
  return openJobs(state, now).filter((job) => job.parent === undefined || running.has(job.parent));
}

/** The rules of a tick. A test turns a rule off to show that its gate fails without it. */
export interface TickRules {
  /** With `false`, a job starts when its needs fit, also when no safe order remains. */
  readonly safeOrder: boolean;
}

/** The rules of each tick of the package. */
export const TICK_RULES: TickRules = { safeOrder: true };

/** The options of one tick inside the package, for example a tick of the forward run. */
export interface TickOptions {
  /** The most picks of the tick. The default is no limit. */
  readonly limit?: number | undefined;
  /** The end of each job outside the state, by id. A dependency on such a job is complete at its end. */
  readonly outside?: ReadonlyMap<string, number> | undefined;
}

/** The result of the start gate at one time. */
export interface StartGate {
  /** The jobs that can start at this time, in the order of the state. */
  readonly ready: readonly Job[];
  /** The jobs whose dependencies are complete and whose parent runs, but that cannot start at this time, in the order of the state. */
  readonly blocked: readonly Job[];
  /** The job that has the reservation, or `null`. */
  readonly reservation: Job | null;
  /** The facts of the start of each job whose dependencies are complete and whose parent runs. */
  readonly facts: ReadonlyMap<string, StartFacts>;
  /** The jobs of the top level that the reservation holds back. */
  readonly held: ReadonlySet<string>;
  /** The waiting jobs that a running job waits for. The reservation does not hold them back. */
  readonly needed: ReadonlySet<string>;
}

/**
 * This function gives the waiting jobs that a running job waits for. These are the nested jobs of the running trees.
 * Each job that such a job waits for through its dependencies and its parent is in the set too.
 */
function neededJobs(waiting: readonly Job[], running: ReadonlySet<string>): Set<string> {
  const byId = new Map(waiting.map((job) => [job.id, job]));
  const parentOf = (id: string): string | undefined => byId.get(id)?.parent;
  const insideRunning = (job: Job): boolean => {
    const seen = new Set<string>();
    for (let parent = job.parent; typeof parent === "string" && !seen.has(parent); parent = parentOf(parent)) {
      if (running.has(parent)) return true;
      seen.add(parent);
    }
    return false;
  };
  const needed = new Set<string>();
  const stack = waiting.filter(insideRunning).map((job) => job.id);
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (needed.has(id)) continue;
    needed.add(id);
    const job = byId.get(id);
    if (job === undefined) continue;
    for (const dep of job.deps) if (byId.has(dep)) stack.push(dep);
    if (typeof job.parent === "string" && byId.has(job.parent)) stack.push(job.parent);
  }
  return needed;
}

/**
 * This function gives the jobs that can start at one time, and the reservation.
 *
 * - A job starts when each dependency is complete, its parent runs and its draw fits in the free amounts.
 *   A safe order also remains after the start.
 * - The reservation goes to the job of the top level that waited longest past `afterMs` and cannot start. Its claim
 *   is not above the capacity. No other job of the top level takes the room of its claim. A nested job and a job
 *   that a running job waits for are free of the hold, so the hold keeps a safe order.
 */
export function startGate(state: SchedulerState, open: readonly Job[], running: readonly RunningJob[], now: number, rules: TickRules = TICK_RULES): StartGate {
  const room = roomOf(capacityOf(state.resources), running.map((run) => run.job));
  const runningIds = new Set(running.map((run) => run.job.id));
  const candidates = open.filter((job) => job.parent === undefined || runningIds.has(job.parent));
  const facts = new Map(candidates.map((job) => [job.id, startFacts(room, job)]));
  const can = (job: Job): boolean => {
    const fact = facts.get(job.id);
    return fact !== undefined && fact.short.length === 0 && (fact.safe || !rules.safeOrder);
  };
  const top = (job: Job): boolean => facts.get(job.id)?.root === job.id;
  const rule = state.reservation;
  let reservation: Job | null = null;
  if (rule !== undefined) {
    for (const job of candidates) {
      if (!top(job) || can(job) || now - job.since < rule.afterMs || (facts.get(job.id)?.over.length ?? 1) > 0) continue;
      if (reservation === null || job.since < reservation.since) reservation = job;
    }
  }
  const needed = neededJobs(state.waiting, runningIds);
  const held = new Set<string>();
  const hold = reservation === null ? undefined : facts.get(reservation.id)?.claim;
  if (reservation !== null && hold !== undefined) {
    for (const job of candidates) {
      if (job.id === reservation.id || !top(job) || needed.has(job.id)) continue;
      const claim = facts.get(job.id)?.claim ?? {};
      const takes = Object.entries(claim).some(([key, amount]) => amount > 0 && (hold[key] ?? 0) > 0 && freeOf(room, key) - amount < (hold[key] ?? 0));
      if (takes) held.add(job.id);
    }
  }
  const starts = (job: Job): boolean => can(job) && !held.has(job.id);
  return { ready: candidates.filter(starts), blocked: candidates.filter((job) => !starts(job)), reservation, facts, held, needed };
}

/** This function does one tick with a resolved policy. */
export function tickWith(state: SchedulerState, policy: ResolvedPolicy, now: number, rules: TickRules = TICK_RULES, options: TickOptions = {}): TickResult {
  if (typeof now !== "number" || !Number.isFinite(now)) throw new RangeError("The time of a tick is a finite number.");
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  const originals = new Map(state.waiting.map((job) => [job.id, job]));
  let open = openJobs(state, now, options.outside);
  let running: readonly RunningJob[] = state.running;
  const seed = deriveSeed(state.seed, `tick ${state.ticks}`);
  const picks: JobPick[] = [];
  while (picks.length < limit) {
    const { ready, blocked, needed } = startGate(state, open, running, now, rules);
    if (ready.length === 0) break;
    const room = roomOf(capacityOf(state.resources), running.map((run) => run.job));
    const view: PolicyView = {
      now,
      tree: state.tree,
      ready,
      running,
      ended: state.ended,
      resources: state.resources,
      free: Object.fromEntries(state.resources.map((resource) => [resource.id, Math.max(0, freeOf(room, resource.id))])),
      warm: state.warm,
      seed: deriveSeed(seed, `pick ${picks.length}`),
      blocked,
      needed: [...needed],
    };
    const choice = policy.definition.next(view, policy.params);
    if (choice === null) break;
    const job = originals.get(choice.job);
    if (job === undefined || !ready.some((item) => item.id === choice.job)) {
      throw new RangeError(`The policy ${policy.definition.kind} chose the job ${String(choice.job)}, which cannot start now.`);
    }
    running = [...running, { job, start: now }];
    open = open.filter((item) => item.id !== job.id);
    picks.push({ tick: state.ticks, at: now, job: job.id, queue: job.queue, levels: choice.levels ?? [] });
  }
  const started = new Set(picks.map((pick) => pick.job));
  return { picks, state: { ...state, waiting: state.waiting.filter((job) => !started.has(job.id)), running, ticks: state.ticks + 1 } };
}

/**
 * This function does one tick. It asks the policy for one job at a time, and starts each chosen job at `now`.
 * It stops when no job can start or when the policy gives no job.
 *
 * - A job can start when each dependency ended at `now` or before, and its parent runs.
 * - A nested job takes the unused needs of its parent first. The rest, its draw, must fit in the free amounts.
 * - A safe order of the running trees must remain after the start (the rule of the banker). Thus the jobs do not deadlock.
 * - With a reservation rule, a large job that waited too long holds the room of its claim from the other jobs of the top level.
 * - Thus a job does not start when it takes a resource above its capacity.
 * - The function is pure: it reads no clock, it does no I/O and it does not change its inputs.
 * - The same state, policy and time give the same picks. A policy that draws gets its seed from the state.
 * - The function does not check the state. Check a new state with `stateProblems`.
 *
 * @param state - The state before the tick.
 * @param policy - The policy as data.
 * @param now - The time of the tick, in milliseconds.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @returns The picks in their order, and the state after the tick.
 * @throws RangeError when the policy has a problem, when it chooses a job that cannot start, or when the time is not finite
 */
export function tick(state: SchedulerState, policy: PolicySpec, now: number, registry: PolicyRegistry = POLICIES): TickResult {
  return tickWith(state, resolvePolicy(policy, registry), now);
}
