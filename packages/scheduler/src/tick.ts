/**
 * The tick of the scheduler: one pure function from a state, a policy and a time to the picks and the next state.
 */
import { deriveSeed } from "@mark1russell7/rigor-generators";
import type { Job, RunningJob, SchedulerState } from "./model.ts";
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

/** This function gives the time at which each complete job ended. */
function doneTimes(state: SchedulerState): Map<string, number> {
  const done = new Map<string, number>();
  for (const record of state.ended) if (record.done) done.set(record.id, record.end);
  return done;
}

/**
 * This function gives the jobs of a state whose dependencies are complete, in the order of the state.
 * The `since` of a job with dependencies is the later of its own `since` and the end of its last dependency.
 * A dependency that ends after `now` is not complete at `now`.
 * The function does not examine the needs. `tick` also holds a job whose needs do not fit.
 *
 * @param now - The time of the read. The default is the end of time: each complete record counts.
 */
export function readyJobs(state: SchedulerState, now: number = Number.POSITIVE_INFINITY): Job[] {
  const done = doneTimes(state);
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

/** This function does one tick with a resolved policy. */
export function tickWith(state: SchedulerState, policy: ResolvedPolicy, now: number): TickResult {
  if (typeof now !== "number" || !Number.isFinite(now)) throw new RangeError("The time of a tick is a finite number.");
  const capacity = new Map(state.resources.map((resource) => [resource.id, resource.capacity]));
  const used = new Map<string, number>();
  const hold = (job: Job): void => {
    // A negative need is a problem of the state. It frees nothing.
    for (const [key, amount] of Object.entries(job.needs)) used.set(key, (used.get(key) ?? 0) + Math.max(0, amount));
  };
  for (const run of state.running) hold(run.job);
  // A need of 0 fits also when the resource is full or unknown.
  const fits = (job: Job): boolean => Object.entries(job.needs).every(([key, amount]) => amount <= 0 || (used.get(key) ?? 0) + amount <= (capacity.get(key) ?? 0));
  const originals = new Map(state.waiting.map((job) => [job.id, job]));
  let open = readyJobs(state, now);
  let running: readonly RunningJob[] = state.running;
  const seed = deriveSeed(state.seed, `tick ${state.ticks}`);
  const picks: JobPick[] = [];
  for (;;) {
    const ready = open.filter(fits);
    if (ready.length === 0) break;
    const view: PolicyView = {
      now,
      tree: state.tree,
      ready,
      running,
      ended: state.ended,
      resources: state.resources,
      free: Object.fromEntries(state.resources.map((resource) => [resource.id, Math.max(0, resource.capacity - (used.get(resource.id) ?? 0))])),
      warm: state.warm,
      seed: deriveSeed(seed, `pick ${picks.length}`),
    };
    const choice = policy.definition.next(view, policy.params);
    if (choice === null) break;
    const job = originals.get(choice.job);
    if (job === undefined || !ready.some((item) => item.id === choice.job)) {
      throw new RangeError(`The policy ${policy.definition.kind} chose the job ${String(choice.job)}, which cannot start now.`);
    }
    hold(job);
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
 * - A job can start when each dependency ended at `now` or before, and its needs fit in the free amount of each resource.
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
