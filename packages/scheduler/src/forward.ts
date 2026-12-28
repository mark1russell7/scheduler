/**
 * The forward run of the scheduler: the picks of a policy from a start time to a horizon, on a clock.
 *
 * - The run does ticks of the engine. After the ticks of one time, the clock moves to the next end.
 *   That end is a planned end of a running job, or the end of a job outside the state. The run stops at the horizon, or when no job waits.
 * - The duration of a job comes from its size: a quantile of each law, or one seeded draw from each law.
 *   The median gives the plan with no draws.
 * - With worker lanes, each lane is one unit of a resource. A free lane takes the next pick, in the order of the lanes.
 *   A lane keeps the affinity key of its last job warm. Each job of a group takes one free lane at the same time.
 * - A nested job runs inside its parent, and it takes no lane. A parent ends when its own time and its last nested job end.
 * - A loan ends at its time in the run. The job then runs on in its own room, or its run stops and the job starts again later from its beginning.
 * - The function is pure. The same input gives the same run.
 */
import { deriveSeed, random } from "@mark1russell7/rigor-generators";
import { takeLoansBack, type LoanEnd } from "./loan.ts";
import { jobContext, stateProblems, type Job, type RunningJob, type SchedulerState } from "./model.ts";
import { POLICIES } from "./policies.ts";
import { policyProblems, resolvePolicy, type PickLevel, type PolicyRegistry, type PolicySpec, type ResolvedPolicy } from "./policy.ts";
import { applyEvent } from "./replay.ts";
import { sizeQuantile } from "./size.ts";
import { TICK_RULES, tickWith, type JobPick, type PickStep } from "./tick.ts";

/** One worker lane of a forward run. */
export interface ForwardLane {
  readonly id: string;
  /** The affinity key that is warm on the lane at the start. The default is `null`: no key is warm. */
  readonly warm?: string | null | undefined;
}

/** The worker lanes of a forward run. Each lane is one unit of one resource. */
export interface ForwardLanes {
  /** The id of the resource of the lanes. Its capacity is the count of the lanes. */
  readonly resource: string;
  /** The lanes, in order. A free lane takes the next pick before the free lanes after it. */
  readonly lanes: readonly ForwardLane[];
}

/**
 * The rule that gives the duration of a job from its size.
 *
 * - `quantile`: the quantile `p` of each size. The value 0.5 gives the median.
 * - `draw`: one draw from the law of each size. The draw of a job comes from `seed` and the id of the job.
 */
export type ForwardDurations = { readonly kind: "quantile"; readonly p: number } | { readonly kind: "draw"; readonly seed: number };

/** The input of a forward run. */
export interface ForwardInput {
  /** The state at the start. Its jobs that run at the start hold no lane. */
  readonly state: SchedulerState;
  readonly policy: PolicySpec;
  /** The time of the first tick, in milliseconds. */
  readonly start: number;
  /** The length of the run, in milliseconds. A job starts only before `start + horizonMs`. */
  readonly horizonMs: number;
  /** The milliseconds of one unit of size. The default is 1: a size is in milliseconds. */
  readonly unitMs?: number | undefined;
  /** The rule of the durations. The default is the median of each size. */
  readonly durations?: ForwardDurations | undefined;
  /**
   * The worker lanes. Without lanes, each tick starts each job that the policy picks and that fits, and the warm keys
   * of the state do not change.
   */
  readonly lanes?: ForwardLanes | undefined;
  /**
   * The planned end of each job that runs at the start, by id. The default is the start of the job plus its duration.
   * A job with nested jobs does not end before its last nested job ends.
   */
  readonly ends?: Readonly<Record<string, number>> | undefined;
  /**
   * The planned end of each job outside the state that a job depends on, by id. Such a job holds no resource, and its end
   * counts for no queue. A dependency on a job that is not in the state and not in this record does not end in the run.
   */
  readonly outside?: Readonly<Record<string, number>> | undefined;
}

/** One pick of a forward run. */
export interface ForwardPick {
  /** The place of the pick, from 1. */
  readonly rank: number;
  readonly job: string;
  readonly queue: string;
  /** The id of the lane of the pick. It is `null` for a run without lanes, and for a nested job, which takes no lane. */
  readonly lane: string | null;
  /** The start, in milliseconds. */
  readonly start: number;
  /**
   * The planned end, in milliseconds. For a job with nested jobs, it is not before the end of the last nested job.
   * With a nested job that does not start, the job still runs at the horizon. Then the end is not before the horizon.
   */
  readonly end: number;
  /** The facts of each level of the tree at the pick, from the policy. */
  readonly levels: readonly PickLevel[];
  /** The amounts that the job borrowed, or no value for a start with no loan. */
  readonly loan?: Readonly<Record<string, number>> | undefined;
}

/** One run that stopped, because its loan ended and its job did not fit. The job waited again from `end`. */
export interface ForwardStop {
  readonly job: string;
  readonly queue: string;
  /** The id of the lane of the run, or `null`. */
  readonly lane: string | null;
  /** The start of the run, in milliseconds. */
  readonly start: number;
  /** The time at which the run stopped, in milliseconds. */
  readonly end: number;
}

/**
 * The reason why a job does not start in a forward run.
 *
 * - `outside`: the job depends on the jobs `jobs`, which the run does not run.
 * - `late`: the job depends on the jobs `jobs`, which do not end before the horizon.
 * - `parent`: the job runs inside the job in `jobs`, which does not start before the horizon.
 * - `horizon`: the dependencies end before the horizon, but the job gets no pick before the horizon.
 */
export type UnplannedReason =
  | { readonly kind: "outside"; readonly jobs: readonly string[] }
  | { readonly kind: "late"; readonly jobs: readonly string[] }
  | { readonly kind: "parent"; readonly jobs: readonly string[] }
  | { readonly kind: "horizon" };

/** One job that does not start in a forward run, with the reason. */
export interface Unplanned {
  readonly job: string;
  readonly reason: UnplannedReason;
}

/** The result of a forward run. */
export interface ForwardRun {
  /** The picks in their order. A job is in the list one time. When a loan stopped a run of the job, the pick is the start after it. */
  readonly picks: readonly ForwardPick[];
  /** The runs that stopped at the end of their loans, in their order. A run with no such stop does not have the list. */
  readonly stopped?: readonly ForwardStop[] | undefined;
  /** The loans that ended in the run, in their order. A run with no such loan does not have the list. */
  readonly loanEnds?: readonly LoanEnd[] | undefined;
  /** The planned end of each job that runs in the run: each job that runs at the start, and each pick. */
  readonly ends: Readonly<Record<string, number>>;
  /** The jobs that wait at the end of the run, in the order of the state, each with the reason. */
  readonly unplanned: readonly Unplanned[];
  /** The end of the horizon, in milliseconds. */
  readonly horizonEnd: number;
  /** The state at the last time of the run. */
  readonly state: SchedulerState;
}

/** This function tells if a value is a finite number. */
function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** This function gives the duration of a job, in milliseconds, by the rule of the input. */
function durationRule(input: ForwardInput): (job: Job) => number {
  const unit = input.unitMs ?? 1;
  const rule = input.durations ?? { kind: "quantile", p: 0.5 };
  if (rule.kind === "quantile") return (job) => sizeQuantile(job.size, rule.p, input.state.seed) * unit;
  return (job) => sizeQuantile(job.size, random(deriveSeed(rule.seed, `size ${job.id}`)).next(), rule.seed) * unit;
}

/** This function gives the problems of the lanes of a run. */
function laneProblems(input: ForwardInput): string[] {
  const lanes = input.lanes;
  if (lanes === undefined) return [];
  const problems: string[] = [];
  if (!Array.isArray(lanes.lanes) || lanes.lanes.length === 0) return ["The run needs at least one lane."];
  const ids = new Set<string>();
  for (const lane of lanes.lanes) {
    if (typeof lane.id !== "string" || lane.id.trim() === "") problems.push("A lane needs an id.");
    else if (ids.has(lane.id)) problems.push(`The lane ${lane.id} is in the list two times.`);
    ids.add(lane.id);
    if (lane.warm !== undefined && lane.warm !== null && typeof lane.warm !== "string") problems.push(`The lane ${lane.id} has a warm key that is not a text or null.`);
  }
  const resource = input.state.resources.find((each) => each.id === lanes.resource);
  if (resource === undefined) problems.push(`The lanes are units of the unknown resource ${lanes.resource}.`);
  else if (resource.capacity !== lanes.lanes.length) problems.push(`The resource ${lanes.resource} has the capacity ${resource.capacity}, but the run has ${lanes.lanes.length} lanes.`);
  for (const job of input.state.waiting) {
    if (job.parent !== undefined) {
      if ((job.needs[lanes.resource] ?? 0) !== 0) problems.push(`The job ${job.id} runs inside the job ${job.parent}, so it holds no lane and needs 0 of the resource ${lanes.resource}.`);
    } else if (job.needs[lanes.resource] !== 1) problems.push(`The job ${job.id} waits, so it needs 1 of the resource ${lanes.resource}: one lane.`);
  }
  for (const run of input.state.running) {
    if ((run.job.needs[lanes.resource] ?? 0) !== 0) problems.push(`The job ${run.job.id} runs at the start, so it holds no lane and needs 0 of the resource ${lanes.resource}.`);
  }
  return problems;
}

/**
 * This function gives the problems of the input of a forward run. An empty list tells that the input is good.
 *
 * It examines the times, the rule of the durations, the policy, the state, the lanes, the planned ends and the jobs
 * outside the state. A dependency on a job that is not in the state is not a problem: the job does not start.
 * In a run with lanes, a waiting job of the top level needs one lane, and a nested job needs no lane.
 *
 * @param input - The input of the run.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 */
export function forwardProblems(input: ForwardInput, registry: PolicyRegistry = POLICIES): string[] {
  const problems: string[] = [];
  if (!finite(input.start)) problems.push("The start of the run is not a finite number.");
  if (!finite(input.horizonMs) || input.horizonMs <= 0) problems.push("The horizon needs a finite length above 0.");
  if (input.unitMs !== undefined && (!finite(input.unitMs) || input.unitMs <= 0)) problems.push("The unit of the sizes needs a finite length above 0.");
  const rule = input.durations;
  if (rule !== undefined) {
    if (rule.kind === "quantile" && !(finite(rule.p) && rule.p >= 0 && rule.p <= 1)) problems.push("The quantile of the durations needs a probability from 0 to 1.");
    else if (rule.kind === "draw" && !finite(rule.seed)) problems.push("The draw of the durations needs a finite seed.");
    else if (rule.kind !== "quantile" && rule.kind !== "draw") problems.push("The rule of the durations is not quantile or draw.");
  }
  problems.push(...policyProblems(input.policy, registry));
  const state = input.state;
  const context = jobContext(state);
  const live = [...state.waiting, ...state.running.map((run) => run.job)];
  // A dependency on a job that is not in the state is good here. A complete record of each such job lets the check of the state pass.
  const absent = [...new Set(live.flatMap((job) => (Array.isArray(job.deps) ? job.deps : []).filter((dep) => !context.jobs.has(dep))))];
  const checked = { ...state, ended: [...state.ended, ...absent.map((id) => ({ id, queue: "", start: 0, end: 0, done: true }))] };
  problems.push(...stateProblems(checked));
  problems.push(...laneProblems(input));
  const running = new Map(state.running.map((run) => [run.job.id, run]));
  // A job id is free text, so a `Map` holds the planned ends: a record also gives the keys of `Object.prototype`.
  const ends = new Map(Object.entries(input.ends ?? {}));
  for (const [id, end] of ends) {
    const run = running.get(id);
    if (run === undefined) problems.push(`The planned end of ${id} is for a job that does not run at the start.`);
    else if (!finite(end) || end < run.start) problems.push(`The planned end of the job ${id} is not a finite time after its start.`);
  }
  for (const [id, end] of Object.entries(input.outside ?? {})) {
    if (context.jobs.has(id)) problems.push(`The job ${id} is in the state, so it has no end outside the state.`);
    if (!finite(end)) problems.push(`The end of the outside job ${id} is not a finite number.`);
  }
  // The durations need a good state and a good rule.
  if (problems.length > 0) return problems;
  const duration = durationRule(input);
  for (const job of live) {
    if (ends.has(job.id) && running.has(job.id)) continue;
    const value = duration(job);
    if (!finite(value) || value < 0) problems.push(`The job ${job.id} has a duration that is not a finite number of 0 or more.`);
  }
  return problems;
}

/** This function gives the running jobs that have no nested job that runs or waits. Only such a job can end. */
function endable(state: SchedulerState): readonly RunningJob[] {
  const parents = new Set<string>();
  for (const job of state.waiting) if (job.parent !== undefined) parents.add(job.parent);
  for (const { job } of state.running) if (job.parent !== undefined) parents.add(job.parent);
  return parents.size === 0 ? state.running : state.running.filter((run) => !parents.has(run.job.id));
}

/**
 * This function applies the end of each running job whose planned end is at `now` or before, in the order of the ends.
 * A job with a nested job that runs or waits does not end. The end of a nested job moves the planned end of its parent
 * to that time, when the parent has an earlier end. So each round can end the parents of the jobs of the last round.
 */
function endRuns(state: SchedulerState, ends: Map<string, number>, now: number): SchedulerState {
  let next = state;
  for (;;) {
    const due = endable(next)
      .map(({ job }, index) => ({ job, end: ends.get(job.id) ?? Number.POSITIVE_INFINITY, index }))
      .filter((run) => run.end <= now)
      .sort((a, b) => a.end - b.end || a.index - b.index);
    if (due.length === 0) return next;
    for (const { job, end } of due) {
      next = applyEvent(next, { type: "end", at: end, job: job.id });
      if (job.parent !== undefined) ends.set(job.parent, Math.max(ends.get(job.parent) ?? end, end));
    }
  }
}

/**
 * This function examines each job that still runs at the end of a run. It moves its planned end to the end of its last nested job.
 * A job with a nested job that waits still runs at the horizon, so its end is not before `horizonEnd`.
 */
function settleEnds(state: SchedulerState, ends: Map<string, number>, horizonEnd: number): void {
  const parentOf = new Map(state.running.map(({ job }) => [job.id, job.parent]));
  const move = (from: string | undefined, end: number): void => {
    for (let id = from; id !== undefined; id = parentOf.get(id)) {
      const own = ends.get(id);
      if (own !== undefined && own < end) ends.set(id, end);
    }
  };
  for (const job of state.waiting) if (job.parent !== undefined && parentOf.has(job.parent)) move(job.parent, horizonEnd);
  // The first end of each job goes up the parents, so the order of the jobs does not count.
  for (const [id, end] of [...parentOf.keys()].map((each) => [each, ends.get(each) ?? 0] as const)) move(parentOf.get(id), end);
}

/** The state of one lane in a run. */
interface LaneState {
  readonly id: string;
  warm: string | null;
  job: string | null;
}

/** The facts of a run that the pick step reads and changes. */
interface Clock {
  readonly policy: ResolvedPolicy;
  readonly outside: ReadonlyMap<string, number>;
  readonly duration: (job: Job) => number;
  readonly ends: Map<string, number>;
  readonly picks: ForwardPick[];
  readonly stopped: ForwardStop[];
  readonly loanEnds: LoanEnd[];
  /** This function gets each step of a tick that starts jobs. */
  readonly observe?: ((step: PickStep) => void) | undefined;
}

/** This function adds the picks of one tick to the run. The function `laneOf` gives the lane of each job, in the order of the picks. */
function record(clock: Clock, before: SchedulerState, picks: readonly JobPick[], now: number, laneOf: (job: Job) => string | null): void {
  const jobs = new Map(before.waiting.map((job) => [job.id, job]));
  for (const pick of picks) {
    const job = jobs.get(pick.job);
    if (job === undefined) continue;
    const end = now + clock.duration(job);
    clock.ends.set(job.id, end);
    clock.picks.push({ rank: clock.picks.length + 1, job: job.id, queue: job.queue, lane: laneOf(job), start: now, end, levels: pick.levels, ...(pick.loan === undefined ? {} : { loan: pick.loan }) });
  }
}

/** This function takes the runs that a loan stopped out of the picks. The job of such a run has no planned end until it starts again. */
function recordEnds(clock: Clock, before: SchedulerState, ends: readonly LoanEnd[]): void {
  for (const end of ends) {
    clock.loanEnds.push(end);
    if (end.end === "returned") continue;
    const index = clock.picks.findIndex((pick) => pick.job === end.job);
    const [pick] = index < 0 ? [] : clock.picks.splice(index, 1);
    const start = pick?.start ?? before.running.find((run) => run.job.id === end.job)?.start ?? end.at;
    clock.stopped.push({ job: end.job, queue: end.queue, lane: pick?.lane ?? null, start, end: end.at });
    clock.ends.delete(end.job);
  }
}

/** This function gives the time of the next end of a loan, or infinity for a state with no loan. */
function nextLoanEnd(state: SchedulerState): number {
  return state.running.reduce((least, run) => Math.min(least, run.loan?.until ?? Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
}

/** This function puts a job on a free lane: the first lane with the key of the job warm, or else the first lane. A nested job takes no lane. */
function takeLane(free: LaneState[], job: Job): string | null {
  if (job.parent !== undefined) return null;
  const warm = free.findIndex((lane) => lane.warm !== null && lane.warm === job.affinity);
  const [lane] = free.splice(Math.max(warm, 0), 1);
  if (lane === undefined) throw new RangeError(`The job ${job.id} has no free lane.`);
  lane.job = job.id;
  lane.warm = job.affinity;
  return lane.id;
}

/** This function frees the lane of a job that does not run. */
function freeLane(lanes: readonly LaneState[], job: string): void {
  for (const lane of lanes) if (lane.job === job) lane.job = null;
}

/**
 * This function does the picks of the free lanes at `now`. Each choice of the policy is for the first free lane, with its warm key.
 *
 * - The chosen job takes that lane. Each other job of its group takes one more free lane.
 * - A nested job takes no lane, so the lane stays free for the next choice. A nested job also starts when no lane is free.
 */
function pickLanes(clock: Clock, state: SchedulerState, lanes: readonly LaneState[], now: number): SchedulerState {
  let next = state;
  for (;;) {
    const free = lanes.filter((lane) => lane.job === null);
    const [first] = free;
    // With no free lane, only a nested job can start.
    if (first === undefined ? !next.waiting.some((job) => job.parent !== undefined) : next.waiting.length === 0) return next;
    const warm = first === undefined || first.warm === null ? [] : [first.warm];
    const result = tickWith({ ...next, warm }, clock.policy, now, TICK_RULES, { choices: 1, outside: clock.outside, observe: clock.observe });
    if (result.picks.length === 0) return next;
    const chosen = result.picks[0]?.job;
    record(clock, next, result.picks, now, (job) => takeLane(job.id === chosen ? free.splice(0, 1) : free, job));
    recordEnds(clock, next, result.loanEnds ?? []);
    for (const end of result.loanEnds ?? []) if (end.end !== "returned") freeLane(lanes, end.job);
    next = { ...result.state, warm: state.warm };
  }
}

/**
 * This function runs a policy forward from `start` to the horizon. It gives the picks with the lane, the start and the end
 * of each. It also gives the planned end of each job that runs, and each job that does not start, with the reason.
 *
 * - At each time, the jobs whose planned end is at that time or before end first. Their ends count for their queues.
 * - A job with nested jobs ends at its planned end or at the end of its last nested job, the later of the two.
 * - Then the free lanes pick, one pick for each lane in the order of the lanes. Without lanes, one tick starts each job that the policy picks.
 * - A group takes one free lane for each of its waiting jobs at the same time. A nested job takes no lane.
 * - Then the clock moves to the next planned end, to the end of a job outside the state or to the end of a loan.
 * - At the end of a loan, a job that fits runs on. The run of another job stops, and the list `stopped` has it. The job then waits again.
 * - The room to lend of the state falls at each end of a job, because the run has no new measure.
 * - In a tie, the policy decides by the order of the waiting jobs of the state.
 *
 * @param input - The input of the run. Check it first with `forwardProblems`.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @returns The picks, the planned ends, the jobs that do not start and the last state.
 * @throws RangeError when the input has a problem
 */
export function forwardRun(input: ForwardInput, registry: PolicyRegistry = POLICIES): ForwardRun {
  return forwardRunWith(input, registry);
}

/**
 * This function does the forward run of `forwardRun`. The function `observe` gets each step of a tick that starts jobs.
 * The plan of the picks uses it.
 *
 * @throws RangeError when the input has a problem
 */
export function forwardRunWith(input: ForwardInput, registry: PolicyRegistry, observe?: (step: PickStep) => void): ForwardRun {
  const problems = forwardProblems(input, registry);
  if (problems.length > 0) throw new RangeError(problems.join(" "));
  const horizonEnd = input.start + input.horizonMs;
  const clock: Clock = {
    policy: resolvePolicy(input.policy, registry),
    outside: new Map(Object.entries(input.outside ?? {})),
    duration: durationRule(input),
    ends: new Map(),
    picks: [],
    stopped: [],
    loanEnds: [],
    observe,
  };
  const planned = new Map(Object.entries(input.ends ?? {}));
  for (const run of input.state.running) clock.ends.set(run.job.id, planned.get(run.job.id) ?? run.start + clock.duration(run.job));
  const lanes: LaneState[] | undefined = input.lanes?.lanes.map((lane) => ({ id: lane.id, warm: lane.warm ?? null, job: null }));
  let state = input.state;
  let now = input.start;
  for (;;) {
    state = endRuns(state, clock.ends, now);
    const back = now < horizonEnd ? takeLoansBack(state, now) : { state, ends: [] };
    recordEnds(clock, state, back.ends);
    state = back.state;
    const running = new Set(state.running.map((run) => run.job.id));
    for (const lane of lanes ?? []) if (lane.job !== null && !running.has(lane.job)) lane.job = null;
    if (now < horizonEnd && state.waiting.length > 0) {
      if (lanes !== undefined) state = pickLanes(clock, state, lanes, now);
      else {
        const result = tickWith(state, clock.policy, now, TICK_RULES, { outside: clock.outside, observe });
        record(clock, state, result.picks, now, () => null);
        recordEnds(clock, state, result.loanEnds ?? []);
        state = result.state;
      }
    }
    // A loan can stop a run, and its job then waits again. So the clock also runs while a job has a loan.
    const loanEnd = nextLoanEnd(state);
    if (state.waiting.length === 0 && !Number.isFinite(loanEnd)) break;
    // Each running job that can end ends at `now` or later. A job that waits for its nested jobs moves no clock. A pick with a duration of 0 ends at `now`, so the clock stays for one more round.
    let next = loanEnd;
    for (const run of endable(state)) next = Math.min(next, clock.ends.get(run.job.id) ?? Number.POSITIVE_INFINITY);
    for (const end of clock.outside.values()) if (end > now) next = Math.min(next, end);
    if (!Number.isFinite(next) || next >= horizonEnd) break;
    now = next;
  }
  settleEnds(state, clock.ends, horizonEnd);
  const picks = clock.picks.map((pick, index) => ({ ...pick, rank: index + 1, end: clock.ends.get(pick.job) ?? pick.end }));
  const loans = { ...(clock.stopped.length === 0 ? {} : { stopped: clock.stopped }), ...(clock.loanEnds.length === 0 ? {} : { loanEnds: clock.loanEnds }) };
  return { picks, ...loans, ends: Object.fromEntries(clock.ends), unplanned: unplannedJobs(input, state, clock, horizonEnd), horizonEnd, state };
}

/** This function gives the reason of each job that waits at the end of a run. */
function unplannedJobs(input: ForwardInput, state: SchedulerState, clock: Clock, horizonEnd: number): Unplanned[] {
  const known = new Set([...jobContext(input.state).jobs, ...clock.outside.keys()]);
  const endOf = (id: string): number => {
    const planned = clock.ends.get(id) ?? clock.outside.get(id);
    if (planned !== undefined) return planned;
    const record = input.state.ended.find((each) => each.id === id && each.done);
    return record === undefined ? Number.POSITIVE_INFINITY : record.end;
  };
  return state.waiting.map((job): Unplanned => {
    const outside = job.deps.filter((dep) => !known.has(dep));
    if (outside.length > 0) return { job: job.id, reason: { kind: "outside", jobs: outside } };
    const late = job.deps.filter((dep) => !(endOf(dep) < horizonEnd));
    if (late.length > 0) return { job: job.id, reason: { kind: "late", jobs: late } };
    if (job.parent !== undefined && !clock.ends.has(job.parent)) return { job: job.id, reason: { kind: "parent", jobs: [job.parent] } };
    return { job: job.id, reason: { kind: "horizon" } };
  });
}
