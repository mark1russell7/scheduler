/**
 * Events and the replay. A list of events with the first state and the policy gives the pick history again, pick for pick.
 */
import { canonicalJson } from "@mark1russell7/rigor-generators";
import { lendableAfterEnd, type LoanEnd } from "./loan.ts";
import { amountProblems, jobContext, jobProblems, joinProblems, type Job, type SchedulerState } from "./model.ts";
import { POLICIES } from "./policies.ts";
import { resolvePolicy, type PolicyRegistry, type PolicySpec } from "./policy.ts";
import { tickWith, type JobPick, type TickResult } from "./tick.ts";

/**
 * One fact that changes a state between the ticks. Each event has its time `at`, in milliseconds.
 *
 * - `submit`: a new job waits. Its dependencies are jobs of the state. Its parent waits or runs. The job does not wait for itself through its parent or its group.
 * - `end`: a running job is complete. Each nested job of it ended first.
 * - `requeue`: a running job stops and waits again, from the time of the event, at the end of the list. Each running nested job of it ended first.
 *   The jobs of its group do not wait for its own end.
 * - `cancel`: a waiting job leaves the state with no record. No job of the state depends on it, and it has no nested job.
 * - `capacity`: a resource gets a new capacity. A new id adds a resource.
 * - `warm`: the list of the warm affinity keys changes.
 * - `lendable`: a new measure of the room that the running jobs hold and do not use. The amounts replace the amounts of the state.
 * - `prune`: the ended records with an end at `before` or earlier leave the state. The records of a job that waits or runs stay.
 *   The record of a complete job stays while a job of the state depends on it. The records of the jobs of `keep` stay too.
 */
export type FactEvent =
  | { readonly type: "submit"; readonly at: number; readonly job: Job }
  | { readonly type: "end"; readonly at: number; readonly job: string }
  | { readonly type: "requeue"; readonly at: number; readonly job: string }
  | { readonly type: "cancel"; readonly at: number; readonly job: string }
  | { readonly type: "capacity"; readonly at: number; readonly resource: string; readonly capacity: number }
  | { readonly type: "warm"; readonly at: number; readonly keys: readonly string[] }
  | { readonly type: "lendable"; readonly at: number; readonly amounts: Readonly<Record<string, number>> }
  | { readonly type: "prune"; readonly at: number; readonly before: number; readonly keep?: readonly string[] | undefined };

/** One event of a replay: a fact, or a tick at the time `at`. */
export type SchedulerEvent = FactEvent | { readonly type: "tick"; readonly at: number };

/** The first place where two pick histories differ. A history that ends early has `null` at that place. */
export interface PickDifference {
  /** The index of the pick, from 0. */
  readonly index: number;
  readonly expected: JobPick | null;
  readonly actual: JobPick | null;
}

/**
 * This function gives the problems of a new job that depends on a stopped job. The stopped job does not wait again, for example after a cancel.
 * Such a dependency does not end, so the new job does not start.
 */
function stoppedProblems(state: SchedulerState, job: Job, live: ReadonlySet<string>): string[] {
  const complete = (id: string): boolean => state.ended.some((record) => record.id === id && record.done);
  return job.deps.filter((dep) => !live.has(dep) && !complete(dep)).map((dep) => `The job ${job.id} depends on the job ${dep}, which stopped and does not wait.`);
}

/**
 * This function applies one fact to a state. It is pure, and it does not change its inputs.
 * A state with no problem stays a state with no problem.
 *
 * @throws RangeError when the event is not good. Examples are a job that the state has already and the end of a job with no start.
 */
export function applyEvent(state: SchedulerState, event: FactEvent): SchedulerState {
  if (typeof event.at !== "number" || !Number.isFinite(event.at)) throw new RangeError("The time of an event is a finite number.");
  switch (event.type) {
    case "submit": {
      if (typeof event.job !== "object" || event.job === null) throw new RangeError("A submit event needs a job.");
      const context = jobContext(state);
      const problems = jobProblems(event.job, context);
      if (context.jobs.has(event.job.id)) problems.push(`The state has the job ${event.job.id} already.`);
      if (problems.length === 0) problems.push(...stoppedProblems(state, event.job, context.live), ...joinProblems(state, event.job));
      if (problems.length > 0) throw new RangeError(problems.join(" "));
      return { ...state, waiting: [...state.waiting, event.job] };
    }
    case "end":
    case "requeue": {
      if (typeof event.job !== "string") throw new RangeError("An end or a requeue event names its job with a text.");
      const index = state.running.findIndex((run) => run.job.id === event.job);
      const run = state.running[index];
      if (run === undefined) throw new RangeError(`The job ${String(event.job)} does not run.`);
      if (event.at < run.start) throw new RangeError(`The job ${event.job} ends before its start.`);
      const inside = state.running.flatMap((each) => (each.job.parent === event.job ? [each.job] : []));
      if (event.type === "end") for (const job of state.waiting) if (job.parent === event.job) inside.push(job);
      if (inside.length > 0) throw new RangeError(`The job ${event.job} has the nested jobs ${inside.map((job) => job.id).join(", ")}. They end first.`);
      const running = state.running.filter((_, at) => at !== index);
      const ended = [...state.ended, { id: run.job.id, queue: run.job.queue, start: run.start, end: event.at, done: event.type === "end" }];
      const lendable = state.lendable === undefined ? {} : { lendable: lendableAfterEnd(state, run) };
      if (event.type === "end") return { ...state, running, ended, ...lendable };
      const back: Job = { ...run.job, since: event.at };
      const problems = joinProblems({ ...state, running, ended }, back);
      if (problems.length > 0) throw new RangeError(problems.join(" "));
      return { ...state, running, ended, waiting: [...state.waiting, back], ...lendable };
    }
    case "cancel": {
      if (typeof event.job !== "string") throw new RangeError("A cancel event names its job with a text.");
      if (state.waiting.every((job) => job.id !== event.job)) throw new RangeError(`The job ${event.job} does not wait.`);
      const inside = state.waiting.filter((job) => job.parent === event.job).map((job) => job.id);
      if (inside.length > 0) throw new RangeError(`The job ${event.job} has the nested jobs ${inside.join(", ")}. They are cancelled first.`);
      const after = state.waiting.filter((job) => job.deps.includes(event.job)).map((job) => job.id);
      if (after.length > 0) throw new RangeError(`The jobs ${after.join(", ")} depend on the job ${event.job}. They are cancelled first.`);
      return { ...state, waiting: state.waiting.filter((job) => job.id !== event.job) };
    }
    case "capacity": {
      const { resource, capacity } = event;
      if (typeof resource !== "string" || resource.trim() === "") throw new RangeError("A resource needs an id.");
      if (typeof capacity !== "number" || !Number.isFinite(capacity) || capacity < 0) throw new RangeError(`The resource ${resource} needs a capacity of 0 or more.`);
      if (state.resources.every((item) => item.id !== resource)) return { ...state, resources: [...state.resources, { id: resource, capacity }] };
      return { ...state, resources: state.resources.map((item) => (item.id === resource ? { ...item, capacity } : item)) };
    }
    case "warm":
      if (!Array.isArray(event.keys) || !event.keys.every((key) => typeof key === "string")) throw new RangeError("The keys of a warm event are a list of texts.");
      return { ...state, warm: [...event.keys] };
    case "lendable": {
      const problems = amountProblems("The room to lend", event.amounts ?? null, new Set(state.resources.map((resource) => resource.id)));
      if (problems.length > 0) throw new RangeError(problems.join(" "));
      return { ...state, lendable: { ...event.amounts } };
    }
    case "prune": {
      const { at, before, keep = [] } = event;
      if (typeof before !== "number" || !Number.isFinite(before) || before > at) throw new RangeError("The time `before` of a prune is a finite number, at the time of the event or before it.");
      if (!Array.isArray(keep) || !keep.every((id) => typeof id === "string")) throw new RangeError("The jobs that a prune keeps are a list of ids.");
      const live = [...state.waiting, ...state.running.map((run) => run.job)];
      const held = new Set([...keep, ...live.map((job) => job.id)]);
      const needed = new Set(live.flatMap((job) => job.deps));
      return { ...state, ended: state.ended.filter((record) => record.end > before || held.has(record.id) || (record.done && needed.has(record.id))) };
    }
    default:
      throw new RangeError(`The event type ${String((event as { readonly type?: unknown }).type)} is not known.`);
  }
}

/**
 * This function replays a list of events from a first state. Each fact changes the state, and each tick adds its picks.
 *
 * - The result is a function of its inputs only. Thus a recorded list of events gives the recorded picks again.
 * - A replay of two lists in sequence gives the same result as a replay of the two lists as one list.
 * - The events go in the order of the list. A time below the time of the event before it is a problem.
 *
 * @param initial - The state before the first event.
 * @param policy - The policy as data.
 * @param events - The facts and the ticks.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @returns The picks of all ticks in their order, the loans that the ticks took back, and the state after the last event.
 * @throws RangeError when the policy or an event is not good. The message has the index of the event.
 */
export function replay(initial: SchedulerState, policy: PolicySpec, events: readonly SchedulerEvent[], registry: PolicyRegistry = POLICIES): TickResult {
  const resolved = resolvePolicy(policy, registry);
  const picks: JobPick[] = [];
  const loanEnds: LoanEnd[] = [];
  let state = initial;
  let last = Number.NEGATIVE_INFINITY;
  events.forEach((event, index) => {
    try {
      if (typeof event !== "object" || event === null) throw new RangeError("An event is an object.");
      if (typeof event.at === "number" && event.at < last) throw new RangeError(`The time ${event.at} is before the time ${last} of the event before it.`);
      if (typeof event.at === "number" && Number.isFinite(event.at)) last = event.at;
      if (event.type === "tick") {
        const result = tickWith(state, resolved, event.at);
        for (const pick of result.picks) picks.push(pick);
        for (const end of result.loanEnds ?? []) loanEnds.push(end);
        state = result.state;
      } else state = applyEvent(state, event);
    } catch (error) {
      if (error instanceof RangeError) throw new RangeError(`The event ${index} is not good. ${error.message}`, { cause: error });
      throw error;
    }
  });
  return { picks, state, ...(loanEnds.length === 0 ? {} : { loanEnds }) };
}

/**
 * This function compares two pick histories. It gives the first place where they differ, or `null` when they are equal.
 * Two picks are equal when their canonical JSON texts are equal.
 *
 * @param expected - The recorded history.
 * @param actual - The history of a replay.
 */
export function pickDifference(expected: readonly JobPick[], actual: readonly JobPick[]): PickDifference | null {
  const count = Math.max(expected.length, actual.length);
  for (let index = 0; index < count; index += 1) {
    const before = expected[index] ?? null;
    const after = actual[index] ?? null;
    if (before === null || after === null || canonicalJson(before) !== canonicalJson(after)) return { index, expected: before, actual: after };
  }
  return null;
}
