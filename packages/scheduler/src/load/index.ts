/**
 * The seeded load of a shared machine: jobs that come in bursts, the policies of the engine on them, and the numbers of the run.
 *
 * - `loadJobs` makes the jobs from the laws of each kind: the real time, the real use and the lease.
 * - `runLoad` runs the engine on the jobs. It gives the record of each job, samples over time and the score.
 * - `compareLoads` runs each policy on the same jobs.
 *
 * Each function is pure: the input holds the seed, and no function reads a clock. A policy sees the lease and the expected time of a job.
 * It does not see the real use and the real time. The simulator of `/simulate` has a fixed backlog, workers and days. This part has an
 * open stream of jobs, amounts of memory or processors, and milliseconds.
 */
import { deriveSeed, random, sampler, type Random } from "@mark1russell7/rigor-generators";
import { mean, quantileSorted } from "@mark1russell7/rigor-statistics";
import { emptyState, queuePaths, stateProblems, type Job, type QueueTree, type ReservationRule, type Resource, type SchedulerState } from "../model.ts";
import { POLICIES } from "../policies.ts";
import { historyOf, policyProblems, resolvePolicy, type PolicyRegistry, type PolicySpec } from "../policy.ts";
import type { LoanEnd } from "../loan.ts";
import { applyEvent } from "../replay.ts";
import { sizeProblem, type JobSize } from "../size.ts";
import { tickWith } from "../tick.ts";

const HOUR_MS = 3_600_000;

/** The largest count of jobs that a load can expect in its horizon. */
export const LOAD_MAX_JOBS = 100_000;

/** The largest count of the samples of a run. */
export const LOAD_MAX_SAMPLES = 100_000;

/** A number that a load draws: a law, and the limits of a draw. A draw outside a limit gets the value of the limit. */
export interface LoadDraw {
  /** A fixed number, or a law of `@mark1russell7/rigor-generators`. */
  readonly law: JobSize;
  /** The smallest value. The default is 0. */
  readonly min?: number | undefined;
  /** The largest value. The default is no limit. */
  readonly max?: number | undefined;
}

/** One kind of job. */
export interface LoadKind {
  readonly id: string;
  /** The weight of the kind in its stream, 0 or more. */
  readonly share: number;
  /** The real time of a job, in milliseconds. A job takes 1 millisecond or more. */
  readonly durationMs: LoadDraw;
  /** The real use of the measured resource. */
  readonly use: LoadDraw;
  /**
   * The use of a job divided by its lease. The default is 1: the lease is the use. A value of 0.5 is a lease of two times the use.
   * A value above 1 is a lease that is too small. The draw is 0.01 or more.
   */
  readonly useOfLease?: LoadDraw | undefined;
  /** The needs of the other resources. For an exclusive slot, use a resource of the capacity 1 and a need of 1. */
  readonly needs?: Readonly<Record<string, LoadDraw>> | undefined;
  /** The claim of a job divided by its lease, for the measured resource. A draw below 1 is 1. With no value, a job has no claim. */
  readonly claimOfLease?: LoadDraw | undefined;
  /** The room of the measured resource above the capacity that a job of the kind can use, for example a forced start. The default is no such room. */
  readonly reserve?: number | undefined;
  /**
   * The longest time of a loan of a job, in milliseconds. The default is no loan. In a load with such a kind, the machine measures
   * the room that the leases do not use before each tick. The policy gives the loans, for example `lease-queue` with `loanMaxMs`.
   */
  readonly loanMs?: number | undefined;
}

/** One stream of jobs. The jobs come in bursts, and each burst goes to one queue. */
export interface LoadStream {
  /** The id of the stream. The id of a job is `<stream>#<number>`. */
  readonly id: string;
  /** The mean count of the bursts in one hour, 0 or more. The time between two bursts has an exponential law. */
  readonly burstsPerHour: number;
  /** The chance of one more job after each job of a burst, from 0 to below 1. The default is 0. */
  readonly more?: number | undefined;
  /** The largest count of the jobs of a burst. The default is 8. */
  readonly maxJobs?: number | undefined;
  /** The largest time between two jobs of a burst, in milliseconds. Each time is uniform from 0 to this value. The default is 0. */
  readonly gapMs?: number | undefined;
  /** The kinds of the jobs of the stream. */
  readonly kinds: readonly LoadKind[];
}

/** The capacity of the measured resource from a time. */
export interface LoadCapacityStep {
  /** The time in milliseconds from the start, 0 or more. */
  readonly at: number;
  readonly capacity: number;
}

/** The input of `loadJobs` and `runLoad`. */
export interface LoadInput {
  /** The resources of the machine. */
  readonly resources: readonly Resource[];
  /** The id of the measured resource, for example memory. A job has a real use of it, and the policy sees only the lease. */
  readonly resource: string;
  /** The changes of the capacity of the measured resource, in the order of the times. */
  readonly capacitySteps?: readonly LoadCapacityStep[] | undefined;
  /** The tree of the queues. Each queue that holds jobs has the same chance to get a burst. */
  readonly tree: QueueTree;
  readonly streams: readonly LoadStream[];
  /** The lease goes up to a multiple of `step`, and it is `min` or more. The defaults are 1 and 0. */
  readonly lease?: { readonly step?: number | undefined; readonly min?: number | undefined } | undefined;
  /** The SD of the natural log of the expected time divided by the real time. The default is 0: the expected time is the real time. */
  readonly timeError?: number | undefined;
  /** The chance of each special priority. The other jobs have the priority `priority`. */
  readonly priorities?: readonly { readonly priority: number; readonly chance: number }[] | undefined;
  /** The priority of a job with no special priority. The value 0 comes first. The default is 0. */
  readonly priority?: number | undefined;
  readonly policy: PolicySpec;
  /** The rule of the reservation for a large job, or no value for no reservation. */
  readonly reservation?: ReservationRule | undefined;
  /** The length of the run, in milliseconds, above 0. */
  readonly horizonMs: number;
  /** The time between two samples, in milliseconds. The default is one minute. */
  readonly sampleMs?: number | undefined;
  /** A job with a lease of this amount or more is a large job in the score. With no value, no job is a large job. */
  readonly largeFrom?: number | undefined;
  readonly seed: number;
}

/** One job of a load. */
export interface LoadJob {
  /**
   * The job of the engine. Its size is the expected time in milliseconds, and its needs hold the lease.
   * Its score is the lease, so the policy `score-order` starts the largest job that fits.
   */
  readonly job: Job;
  /** The id of the kind of the job. */
  readonly kind: string;
  /** The real time of the job, in milliseconds. */
  readonly durationMs: number;
  /** The real use of the measured resource. */
  readonly use: number;
}

/** The record of one job after a run. */
export interface LoadRecord extends LoadJob {
  /** The start of the job, or `null` for a job that did not start. When a loan stopped a run of the job, it is the start after the stop. */
  readonly start: number | null;
  /** The end of the job. The value is `null` for a job that did not end inside the horizon. */
  readonly end: number | null;
  /** The value is `true` for a job with a need above the largest capacity. It does not wait, and it does not start. */
  readonly refused: boolean;
}

/** The state of the machine at one time. */
export interface LoadSample {
  /** The time, in milliseconds from the start. */
  readonly at: number;
  /** The count of the jobs that wait. */
  readonly waiting: number;
  /** The count of the jobs that run. */
  readonly running: number;
  /** The real use of the measured resource. */
  readonly used: number;
  /** The amount of the measured resource that the leases hold. */
  readonly held: number;
  /** The capacity of the measured resource. */
  readonly capacity: number;
}

/** The numbers of the loans of a run. */
export interface LoadLoans {
  /** The count of the starts with a loan. */
  readonly given: number;
  /** The count of the loans that returned: the job ran on in its own room. */
  readonly returned: number;
  /** The count of the runs that stopped at the end of the loan. */
  readonly expired: number;
  /** The count of the runs that stopped before the end of the loan. */
  readonly early: number;
  /** The time of the runs that stopped, in milliseconds. */
  readonly lostMs: number;
}

/** The numbers of a run. A job that waits at the end counts with its wait up to the end. A refused job has no wait. */
export interface LoadScore {
  /** The count of the jobs with a wait. */
  readonly jobs: number;
  readonly finished: number;
  /** The count of the jobs that wait at the end. */
  readonly waiting: number;
  readonly refused: number;
  /** The mean wait, in milliseconds. */
  readonly waitMeanMs: number;
  /** The quantile 0.95 of the waits, in milliseconds. */
  readonly waitP95Ms: number;
  readonly waitMaxMs: number;
  /** The count of the large jobs. */
  readonly large: number;
  /** The mean wait of the large jobs, in milliseconds. */
  readonly largeWaitMeanMs: number;
  /** The real use as a part of the capacity over the run. */
  readonly useOfCapacity: number;
  /** The part of the leases that no job uses. A value below 0 tells that the jobs use more than their leases. */
  readonly unusedLease: number;
  /** The time for which the real use is above the capacity, in milliseconds. */
  readonly overMs: number;
  /** The numbers of the loans. Only a load with a kind that can borrow has them. */
  readonly loans?: LoadLoans | undefined;
}

/** The result of `runLoad`. */
export interface LoadRun {
  /** The record of each job, in the order of the arrivals. */
  readonly jobs: readonly LoadRecord[];
  readonly samples: readonly LoadSample[];
  readonly score: LoadScore;
}

/** One policy of `compareLoads`. */
export interface LoadPolicy {
  readonly label: string;
  readonly policy: PolicySpec;
  /** The reservation rule of this policy. The value `null` is no reservation. The default is the rule of the input. */
  readonly reservation?: ReservationRule | null | undefined;
}

/** The score of one policy. */
export interface LoadComparison {
  readonly label: string;
  readonly score: LoadScore;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const amount = (value: unknown): boolean => finite(value) && value >= 0;

/** This function gives the problems of one draw. */
function drawProblems(name: string, draw: LoadDraw): string[] {
  const problems: string[] = [];
  const size = sizeProblem(draw.law);
  if (size !== undefined) problems.push(`${name} has a bad law: ${size}.`);
  const { min = 0, max } = draw;
  if (!amount(min)) problems.push(`${name} needs a smallest value of 0 or more.`);
  if (max !== undefined && (!finite(max) || max < min)) problems.push(`${name} needs a largest value that is not below its smallest value.`);
  return problems;
}

/** This function gives the problems of one stream. */
function streamProblems(stream: LoadStream, input: LoadInput): string[] {
  const name = `The stream ${stream.id}`;
  const problems: string[] = [];
  const { more = 0, maxJobs = 8, gapMs = 0 } = stream;
  if (stream.id.trim() === "") problems.push("A stream needs an id.");
  if (!amount(stream.burstsPerHour)) problems.push(`${name} needs a rate of 0 or more bursts in one hour.`);
  if (!finite(more) || more < 0 || more >= 1) problems.push(`${name} needs a chance of one more job from 0 to below 1.`);
  if (!Number.isInteger(maxJobs) || maxJobs < 1) problems.push(`${name} needs a largest burst of 1 or more jobs.`);
  if (!amount(gapMs)) problems.push(`${name} needs a time of 0 or more between two jobs.`);
  if (!stream.kinds.every((kind) => amount(kind.share)) || !stream.kinds.some((kind) => kind.share > 0)) problems.push(`${name} needs a kind with a share above 0, and no share below 0.`);
  const known = new Set(input.resources.map((resource) => resource.id));
  for (const kind of stream.kinds) {
    const of = `of the kind ${kind.id}`;
    problems.push(...drawProblems(`The time ${of}`, kind.durationMs), ...drawProblems(`The use ${of}`, kind.use));
    if (kind.useOfLease !== undefined) problems.push(...drawProblems(`The use of the lease ${of}`, kind.useOfLease));
    if (kind.claimOfLease !== undefined) problems.push(...drawProblems(`The claim ${of}`, kind.claimOfLease));
    if (kind.reserve !== undefined && !amount(kind.reserve)) problems.push(`The reserve ${of} is 0 or more.`);
    if (kind.loanMs !== undefined && !(finite(kind.loanMs) && kind.loanMs > 0)) problems.push(`The time of a loan ${of} is above 0.`);
    for (const [id, draw] of Object.entries(kind.needs ?? {})) {
      if (id === input.resource) problems.push(`The kind ${kind.id} has a need of the measured resource ${id}. Its lease gives that need.`);
      else if (!known.has(id)) problems.push(`The kind ${kind.id} needs the unknown resource ${id}.`);
      problems.push(...drawProblems(`The need of ${id} ${of}`, draw));
    }
  }
  return problems;
}

/** This function gives the problems of the capacity steps. */
function stepProblems(steps: readonly LoadCapacityStep[]): string[] {
  const problems: string[] = [];
  if (!steps.every((step) => amount(step.at) && amount(step.capacity))) problems.push("Each capacity step needs a time and a capacity of 0 or more.");
  if (steps.some((step, i) => i > 0 && step.at <= (steps[i - 1] as LoadCapacityStep).at)) problems.push("The capacity steps are not in the order of their times.");
  return problems;
}

/** This function gives the mean count of the jobs of a burst. */
function burstMean(more: number, maxJobs: number): number {
  return more === 0 ? 1 : (1 - more ** maxJobs) / (1 - more);
}

/**
 * This function gives the problems of a load. An empty list tells that the load is good.
 *
 * @param input - The machine, the streams and the policy.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 */
export function loadProblems(input: LoadInput, registry: PolicyRegistry = POLICIES): string[] {
  const { horizonMs, sampleMs = 60_000, timeError = 0, priorities = [], priority = 0, lease = {}, streams } = input;
  const problems = stateProblems(firstState(input));
  if (queuePaths(input.tree).size === 0) problems.push("The tree has no queue that holds jobs.");
  if (!input.resources.some((resource) => resource.id === input.resource)) problems.push(`The measured resource ${input.resource} is not in the list of resources.`);
  problems.push(...stepProblems(input.capacitySteps ?? []));
  if (streams.length === 0) problems.push("The load needs a stream.");
  if (new Set(streams.map((stream) => stream.id)).size < streams.length) problems.push("Two streams have the same id.");
  for (const stream of streams) problems.push(...streamProblems(stream, input));
  const { step = 1, min = 0 } = lease;
  if (!finite(step) || step <= 0) problems.push("The step of a lease is above 0.");
  if (!amount(min)) problems.push("The smallest lease is 0 or more.");
  if (!amount(timeError)) problems.push("The error of the expected time is 0 or more.");
  if (!finite(priority) || !priorities.every((each) => finite(each.priority))) problems.push("Each priority is a finite number.");
  if (!priorities.every((each) => amount(each.chance)) || priorities.reduce((sum, each) => sum + each.chance, 0) > 1) problems.push("The chances of the priorities are 0 or more, and their sum is 1 at most.");
  if (input.largeFrom !== undefined && !amount(input.largeFrom)) problems.push("The lease of a large job is 0 or more.");
  problems.push(...policyProblems(input.policy, registry));
  if (!finite(horizonMs) || horizonMs <= 0) return [...problems, "The horizon needs a finite length above 0."];
  if (!finite(sampleMs) || sampleMs <= 0) problems.push("The time between two samples is above 0.");
  else if (horizonMs / sampleMs > LOAD_MAX_SAMPLES) problems.push(`The run has more than ${LOAD_MAX_SAMPLES} samples.`);
  const jobs = streams.reduce((sum, { burstsPerHour, more = 0, maxJobs = 8 }) => sum + (burstsPerHour * burstMean(more, maxJobs) * horizonMs) / HOUR_MS, 0);
  if (jobs > LOAD_MAX_JOBS) problems.push(`The load expects ${Math.round(jobs)} jobs, and the limit is ${LOAD_MAX_JOBS}.`);
  return problems;
}

/** This function gives the state of the engine before the first job. */
function firstState(input: LoadInput): SchedulerState {
  const state = emptyState(input.tree, input.resources, deriveSeed(input.seed, "policy"));
  return input.reservation === undefined ? state : { ...state, reservation: input.reservation };
}

/** This function throws the problems of a load as one error. */
function refuse(input: LoadInput, registry: PolicyRegistry): void {
  const problems = loadProblems(input, registry);
  if (problems.length > 0) throw new RangeError(problems.join(" "));
}

/** This function gives the generator of the values of one draw, inside its limits. */
function drawer({ law, min = 0, max = Number.MAX_SAFE_INTEGER }: LoadDraw, r: Random): () => number {
  const next = typeof law === "number" ? () => law : sampler(law, r);
  return () => Math.min(max, Math.max(min, next()));
}

/** This function gives the jobs of one stream. The draws of a job do not read the horizon, so a longer horizon keeps the first jobs. */
function streamJobs(stream: LoadStream, input: LoadInput, queues: readonly string[]): LoadJob[] {
  const { timeError = 0, priorities = [], priority = 0, lease = {}, horizonMs, resource } = input;
  const { step = 1, min: leaseMin = 0 } = lease;
  const { more = 0, maxJobs = 8, gapMs = 0 } = stream;
  if (stream.burstsPerHour === 0) return [];
  const r = random(input.seed).fork(`stream ${stream.id}`);
  // The claims have their own draws. Thus a claim changes no other number of the load.
  const claims = random(input.seed).fork(`claims ${stream.id}`);
  const shares = stream.kinds.map((kind) => kind.share);
  const chances = [...priorities.map((each) => each.chance), Math.max(0, 1 - priorities.reduce((sum, each) => sum + each.chance, 0))];
  const kinds = stream.kinds.map((kind) => ({
    id: kind.id,
    duration: drawer(kind.durationMs, r),
    use: drawer(kind.use, r),
    useOfLease: drawer(kind.useOfLease ?? { law: 1 }, r),
    needs: Object.entries(kind.needs ?? {}).map(([id, draw]) => [id, drawer(draw, r)] as const),
    claimOfLease: kind.claimOfLease === undefined ? undefined : drawer(kind.claimOfLease, claims),
    fields: { ...(kind.reserve === undefined ? {} : { reserve: { [resource]: kind.reserve } }), ...(kind.loanMs === undefined ? {} : { loanMs: kind.loanMs }) },
  }));
  const jobs: LoadJob[] = [];
  let count = 0;
  for (let burst = -Math.log(1 - r.next()) / stream.burstsPerHour; ; burst -= Math.log(1 - r.next()) / stream.burstsPerHour) {
    if (burst * HOUR_MS >= horizonMs) return jobs;
    const queue = r.pick(queues);
    let since = burst * HOUR_MS;
    for (let n = 1; ; n++) {
      const kind = kinds[r.weighted(shares)] as (typeof kinds)[number];
      const use = kind.use();
      const durationMs = Math.max(1, kind.duration());
      const held = Math.max(leaseMin, Math.ceil(use / Math.max(0.01, kind.useOfLease()) / step) * step);
      const needs: Record<string, number> = { [resource]: held };
      for (const [id, need] of kind.needs) needs[id] = need();
      const claim = kind.claimOfLease === undefined ? {} : { claim: { ...needs, [resource]: held * Math.max(1, kind.claimOfLease()) } };
      // The draw of the normal number occurs with no error too. Thus a change of the error changes no other number of the load.
      const expected = Math.max(1, durationMs * Math.exp(timeError * r.normal()));
      const special = priorities[r.weighted(chances)];
      const id = `${stream.id}#${count++}`;
      if (since < horizonMs) {
        const job: Job = { id, queue, size: expected, needs, deps: [], priority: special?.priority ?? priority, affinity: null, since, score: held, ...claim, ...kind.fields };
        jobs.push({ job, kind: kind.id, durationMs, use });
      }
      if (n >= maxJobs || !r.chance(more)) break;
      since += r.range(0, gapMs);
    }
  }
}

/** This function gives the jobs of a load that has no problem, in the order of the arrivals. */
function makeJobs(input: LoadInput): LoadJob[] {
  const queues = [...queuePaths(input.tree).keys()];
  // The sort is stable, so two jobs of one time keep the order of the streams.
  return input.streams.flatMap((stream) => streamJobs(stream, input, queues)).sort((a, b) => a.job.since - b.job.since);
}

/**
 * This function makes the jobs of a load, in the order of the arrivals.
 *
 * - The same input gives the same jobs. The policy, the reservation and the capacity do not change them.
 * - A longer horizon adds jobs and keeps the first ones.
 * - Each stream has its own random numbers, so one more stream does not change the jobs of the others.
 *
 * @param input - The machine, the streams and the seed.
 * @param registry - The definitions of the policies, for the check of the input. The default has the policies of the package.
 * @throws RangeError when the load has a problem
 */
export function loadJobs(input: LoadInput, registry: PolicyRegistry = POLICIES): LoadJob[] {
  refuse(input, registry);
  return makeJobs(input);
}

/** This function gives the numbers of the waits of a run. */
function waitsOf(records: readonly LoadRecord[], input: LoadInput): Pick<LoadScore, "jobs" | "waitMeanMs" | "waitP95Ms" | "waitMaxMs" | "large" | "largeWaitMeanMs"> {
  const wait = (record: LoadRecord): number => (record.start ?? input.horizonMs) - record.job.since;
  const taken = records.filter((record) => !record.refused);
  const waits = taken.map(wait).sort((a, b) => a - b);
  const large = taken.filter((record) => (record.job.needs[input.resource] ?? 0) >= (input.largeFrom ?? Number.POSITIVE_INFINITY)).map(wait);
  return {
    jobs: waits.length,
    waitMeanMs: waits.length === 0 ? 0 : mean(waits),
    waitP95Ms: waits.length === 0 ? 0 : quantileSorted(waits, 0.95),
    waitMaxMs: waits.at(-1) ?? 0,
    large: large.length,
    largeWaitMeanMs: large.length === 0 ? 0 : mean(large),
  };
}

/** This function runs the engine on the jobs of a load that has no problem. */
function runJobs(input: LoadInput, jobs: readonly LoadJob[], registry: PolicyRegistry): LoadRun {
  const { horizonMs, sampleMs = 60_000, resource, capacitySteps = [] } = input;
  const policy = resolvePolicy(input.policy, registry);
  const historyMs = historyOf(policy);
  let state = firstState(input);
  let capacity = state.resources.find((each) => each.id === resource)?.capacity ?? 0;
  const largest = new Map(state.resources.map((each) => [each.id, each.capacity]));
  largest.set(resource, Math.max(capacity, ...capacitySteps.map((step) => step.capacity)));
  const refused = (job: Job): boolean => Object.entries({ ...job.needs, ...job.claim }).some(([id, need]) => need > (largest.get(id) ?? 0) + (job.reserve?.[id] ?? 0));
  const lends = jobs.some(({ job }) => job.loanMs !== undefined);
  const loans = { given: 0, returned: 0, expired: 0, early: 0, lostMs: 0 };

  const byId = new Map(jobs.map((each) => [each.job.id, each]));
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();
  const refusals = new Set<string>();
  const live = new Map<string, number>();
  const samples: LoadSample[] = [];
  let used = 0;
  let held = 0;
  let usedArea = 0;
  let heldArea = 0;
  let capacityArea = 0;
  let overMs = 0;
  let now = 0;
  let nextJob = 0;
  let nextStep = 0;
  /** This function takes a run off the machine, because its loan ended and its job does not fit. */
  const stopRun = ({ job, end }: LoanEnd): void => {
    loans[end] += 1;
    if (end === "returned") return;
    loans.lostMs += now - (starts.get(job) ?? now);
    starts.delete(job);
    live.delete(job);
  };
  for (;;) {
    const loanEnds = lends ? state.running.flatMap((run) => run.loan?.until ?? []) : [];
    const time = Math.min(horizonMs, jobs[nextJob]?.job.since ?? horizonMs, capacitySteps[nextStep]?.at ?? horizonMs, ...live.values(), ...loanEnds);
    // A sample at the time of an event has the state after the event, so it waits for the next pass.
    while (samples.length * sampleMs < time) samples.push({ at: samples.length * sampleMs, waiting: state.waiting.length, running: state.running.length, used, held, capacity });
    const passed = time - now;
    usedArea += used * passed;
    heldArea += held * passed;
    capacityArea += capacity * passed;
    if (used > capacity) overMs += passed;
    now = time;
    for (const [id, end] of live) {
      if (end > now) continue;
      live.delete(id);
      ends.set(id, end);
      state = applyEvent(state, { type: "end", at: now, job: id });
    }
    if (now >= horizonMs) break;
    for (let step = capacitySteps[nextStep]; step !== undefined && step.at <= now; step = capacitySteps[++nextStep]) {
      capacity = step.capacity;
      state = applyEvent(state, { type: "capacity", at: now, resource, capacity });
    }
    const waiting: Job[] = [];
    for (let next = jobs[nextJob]; next !== undefined && next.job.since <= now; next = jobs[++nextJob]) {
      if (refused(next.job)) refusals.add(next.job.id);
      else waiting.push(next.job);
    }
    if (waiting.length > 0) state = { ...state, waiting: [...state.waiting, ...waiting] };
    if (lends) {
      // The measure of the machine: the room of each lease that its job does not use. A job with a loan lends no room.
      const unused = state.running.reduce((sum, { job, loan }) => sum + (loan === undefined ? Math.max(0, (job.needs[resource] ?? 0) - (byId.get(job.id) as LoadJob).use) : 0), 0);
      state = applyEvent(state, { type: "lendable", at: now, amounts: { [resource]: unused } });
    }
    if (state.waiting.length > 0 || loanEnds.length > 0) {
      const { picks, state: after, loanEnds: ended = [] } = tickWith(state, policy, now);
      state = after;
      for (const end of ended) if (end.afterPicks === 0) stopRun(end);
      for (const { job, loan } of picks) {
        starts.set(job, now);
        live.set(job, now + (byId.get(job) as LoadJob).durationMs);
        if (loan !== undefined) loans.given += 1;
      }
      for (const end of ended) if (end.afterPicks > 0) stopRun(end);
    }
    if (Number.isFinite(historyMs) && state.ended.length > 0) state = applyEvent(state, { type: "prune", at: now, before: now - historyMs });
    // Each sum starts at 0 again, so it does not collect the error of many additions.
    used = 0;
    held = 0;
    for (const id of live.keys()) {
      const { job, use } = byId.get(id) as LoadJob;
      used += use;
      held += job.needs[resource] ?? 0;
    }
  }
  const records = jobs.map((each): LoadRecord => ({ ...each, start: starts.get(each.job.id) ?? null, end: ends.get(each.job.id) ?? null, refused: refusals.has(each.job.id) }));
  return {
    jobs: records,
    samples,
    score: {
      ...waitsOf(records, input),
      finished: ends.size,
      waiting: state.waiting.length,
      refused: refusals.size,
      useOfCapacity: capacityArea === 0 ? 0 : usedArea / capacityArea,
      unusedLease: heldArea === 0 ? 0 : (heldArea - usedArea) / heldArea,
      overMs,
      ...(lends ? { loans } : {}),
    },
  };
}

/**
 * This function runs a policy of the engine on the jobs of a load, from the time 0 to the horizon.
 *
 * - The engine does a tick at each arrival, at each end and at each change of the capacity.
 * - A job with a need above the largest capacity is refused at its arrival.
 * - A lower capacity stops no job in its own room. The leases can then be above the capacity for a time.
 * - In a load with a kind that can borrow, the engine also does a tick at the end of each loan. A stopped job waits again, and it starts from its beginning.
 * - The policy sees the lease and the expected time of a job. The real time gives its end, and the real use gives the numbers of the use.
 *
 * @param input - The machine, the streams, the policy and the seed.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @returns The record of each job, the samples and the score.
 * @throws RangeError when the load has a problem
 */
export function runLoad(input: LoadInput, registry: PolicyRegistry = POLICIES): LoadRun {
  refuse(input, registry);
  return runJobs(input, makeJobs(input), registry);
}

/**
 * This function gives the score of each policy on the same jobs, in the order of the policies. Thus a difference of two scores comes
 * from the policies and not from the jobs. One seed is one sample: compare on 20 seeds or more before you choose a policy.
 *
 * @param input - The machine, the streams and the seed. The function does not run the policy of the input.
 * @param policies - The policies, each with its label.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @throws RangeError when the load or a policy has a problem, or when two policies have the same label
 */
export function compareLoads(input: Omit<LoadInput, "policy">, policies: readonly LoadPolicy[], registry: PolicyRegistry = POLICIES): LoadComparison[] {
  if (new Set(policies.map((each) => each.label)).size < policies.length) throw new RangeError("Two policies have the same label.");
  const inputs = policies.map(({ policy, reservation }): LoadInput => ({ ...input, policy, reservation: reservation === undefined ? input.reservation : (reservation ?? undefined) }));
  for (const each of inputs) refuse(each, registry);
  const [first] = inputs;
  if (first === undefined) return [];
  const jobs = makeJobs(first);
  return inputs.map((each, i) => ({ label: (policies[i] as LoadPolicy).label, score: runJobs(each, jobs, registry).score }));
}
