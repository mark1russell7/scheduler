/**
 * The input of the simulator as data. It has jobs with dependencies, a size law for each size class and the workers.
 * It also has a review stage, speedup edges, streams of new jobs, a horizon and a policy. Each value is JSON.
 */
import { stronglyConnectedComponents } from "@mark1russell7/collections/graph";
import { fitLogNormal } from "@mark1russell7/rigor-statistics";
import { stateProblems, type QueueTree, type SchedulerState } from "../model.ts";
import { POLICIES } from "../policies.ts";
import { policyProblems, type PolicyRegistry, type PolicySpec } from "../policy.ts";

/** The milliseconds of one day. The simulator gives the times in days, and the ticks of the engine are in milliseconds. */
export const SIMULATION_DAY_MS = 86_400_000;

/** The id of the resource of the workers in the state of the engine. Each job needs one unit of it. */
export const SIMULATION_WORKERS = "workers";

/** The most runs of one simulation. */
export const SIMULATION_MAX_RUNS = 100_000;

/**
 * A lognormal law of sizes or delays, in days. The logs of the values have the mean `ln(median)` and the SD `spread`.
 * The spread 0 gives the median at each draw.
 */
export interface SizeLaw {
  /** The median, in days, above 0. */
  readonly median: number;
  /** The SD of the natural logs of the values, 0 or more. */
  readonly spread: number;
}

/** One job of a simulation. */
export interface SimulationJob {
  readonly id: string;
  /** The key of a size class in `sizes`, or a fixed work time in days. */
  readonly size: string | number;
  /** The value that the job gives on each day after it ships. The default is 0. */
  readonly value?: number | undefined;
  /** The ids of the jobs that must ship first. Each id is a job of the simulation. */
  readonly deps?: readonly string[] | undefined;
  /**
   * The id of the group of the job, for example an epic. Each group gets a finish date. This group is not the start
   * group of a job of the engine: the jobs of one group start one by one.
   */
  readonly group?: string | undefined;
  /** The id of the queue of the job. The default is `work`. */
  readonly queue?: string | undefined;
  /** The priority of the job. The value 0 comes first. The default is 0. */
  readonly priority?: number | undefined;
  /** The day at which the job is due, from the start. The policy `earliest-deadline` reads it. */
  readonly deadline?: number | undefined;
  /** The day from which the job waits, from the start. A day below 0 is a job that waits from before the start. The default is 0. */
  readonly since?: number | undefined;
}

/**
 * The target of a speedup edge.
 *
 * - `workers`: the work time of each job.
 * - `queue`: the work time of each job of the queue `queue`.
 * - `group`: the work time of each job of the group `group`.
 * - `review`: the review delay and the delay of each fix round of each job.
 */
export type SpeedupTarget =
  | { readonly kind: "workers" }
  | { readonly kind: "queue"; readonly queue: string }
  | { readonly kind: "group"; readonly group: string }
  | { readonly kind: "review" };

/**
 * One speedup edge. From the ship time of the job `job`, the target is faster by `factor`. A work time that starts later
 * is divided by the factor. Two edges on one target multiply.
 */
export interface Speedup {
  readonly job: string;
  /** The factor, above 0. A factor above 1 makes the target faster, and a factor below 1 makes it slower. */
  readonly factor: number;
  readonly target: SpeedupTarget;
}

/**
 * The review stage. A job ships after its work time, its review delay and its fix rounds. The workers do not wait
 * for the review: a worker is free at the end of the work time.
 */
export interface ReviewStage {
  /** The law of the delay from the end of the work to the first review result. */
  readonly delay: SizeLaw;
  /** The chance of one more fix round after each review result, from 0 to 1. */
  readonly fixChance: number;
  /** The law of the delay of each fix round. */
  readonly fixDelay: SizeLaw;
  /** The most fix rounds of one job. The default is 3. */
  readonly maxRounds?: number | undefined;
}

/** A change of the count of the workers from a day, for example from a forecast of a pool. */
export interface WorkerStep {
  /** The day of the change, from the start, 0 or more. */
  readonly day: number;
  /** The count of the workers from that day, a whole number of 0 or more. */
  readonly count: number;
}

/**
 * A stream of new jobs. On each day, `rate` new jobs come on average. The whole part of the rate comes on each day.
 * One more job comes with the chance of the fraction. Each new job comes at a uniform time of its day.
 */
export interface ArrivalStream {
  /** The id of the stream. The id of each new job is `<id>#<day>.<index>`. */
  readonly id: string;
  /** The mean count of new jobs on each day, 0 or more. */
  readonly rate: number;
  /** The key of a size class in `sizes`, or a fixed work time in days. */
  readonly size: string | number;
  /** The value of each new job on each day after it ships. The default is 0. */
  readonly value?: number | undefined;
  readonly queue?: string | undefined;
  /** The group of each new job. A speedup edge on the group applies to it. A new job does not change the finish date of a group. */
  readonly group?: string | undefined;
  readonly priority?: number | undefined;
}

/** The input of a simulation. */
export interface SimulationInput {
  /** The jobs at the start. */
  readonly jobs: readonly SimulationJob[];
  /** The size law of each size class, by key. */
  readonly sizes?: Readonly<Record<string, SizeLaw>> | undefined;
  /** The count of the workers, or the counts by day. The first step of a list is at day 0. */
  readonly workers: number | readonly WorkerStep[];
  /** The length of the simulation, in days, above 0. A job starts only before the horizon. */
  readonly horizonDays: number;
  /** The policy that picks the next job for a free worker. */
  readonly policy: PolicySpec;
  /** The count of the runs, from 1 to `SIMULATION_MAX_RUNS`. */
  readonly runs: number;
  /** The seed of the simulation. Run `i` gets a seed from this seed and `i`, so each policy gets the same seeds. */
  readonly seed: number;
  readonly review?: ReviewStage | undefined;
  readonly speedups?: readonly Speedup[] | undefined;
  readonly arrivals?: readonly ArrivalStream[] | undefined;
  /** The tree of the queues. The default is one queue for each queue that a job or a stream names, each with the share 1. */
  readonly tree?: QueueTree | undefined;
  /** The days of the area of the worth and of the value volume. The default is 30. A value above the horizon gives the horizon. */
  readonly worthDays?: number | undefined;
  /** The jobs that get a worth. The default is each job of `jobs`. Each job costs two runs for each seed. */
  readonly worthOf?: readonly string[] | undefined;
  /** The days of the window of the velocity and the acceleration. The default is 7. */
  readonly window?: number | undefined;
  /** With `true`, the result keeps the record of each run: its seed, the ship time of each job and its value volume. */
  readonly keepRuns?: boolean | undefined;
}

/** The fit of the size law of one size class. */
export interface FittedSizeLaw extends SizeLaw {
  /** The count of the values of the fit. */
  readonly n: number;
}

/** One measured size: the class of a job and its time from the start of the work to the ship, in days. */
export interface SizeRecord {
  readonly size: string;
  readonly days: number;
}

/** The result of `fitSizeLaws`. */
export interface SizeFit {
  /** The law of each class that has a fit, by key. */
  readonly laws: Readonly<Record<string, FittedSizeLaw>>;
  /** The classes with no fit, each with the reason. */
  readonly skipped: readonly { readonly size: string; readonly reason: string }[];
}

/**
 * This function fits the lognormal size law of each size class from measured sizes, with `fitLogNormal` of
 * `@mark1russell7/rigor-statistics`. A class needs 2 values or more, each above 0, and not all equal.
 *
 * @param records - The measured sizes, for example the time from the start to the merge of each item of the history.
 */
export function fitSizeLaws(records: readonly SizeRecord[]): SizeFit {
  const byClass = new Map<string, number[]>();
  for (const record of records) byClass.set(record.size, [...(byClass.get(record.size) ?? []), record.days]);
  const laws: Record<string, FittedSizeLaw> = {};
  const skipped: { readonly size: string; readonly reason: string }[] = [];
  for (const [size, values] of [...byClass].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    try {
      const law = fitLogNormal(values);
      laws[size] = { median: Math.exp(law.meanLog), spread: law.sdLog, n: law.n };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      skipped.push({ size, reason: error.message });
    }
  }
  return { laws, skipped };
}

/** This function tells if a value is a finite number. */
function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** This function gives the problem of a law, or `undefined`. */
function lawProblem(law: SizeLaw | undefined, name: string): string | undefined {
  if (typeof law !== "object" || law === null) return `The law ${name} is not an object.`;
  if (!finite(law.median) || law.median <= 0) return `The law ${name} needs a finite median above 0.`;
  if (!finite(law.spread) || law.spread < 0) return `The law ${name} needs a finite spread of 0 or more.`;
  return undefined;
}

/** This function gives the problem of a size of a job or a stream, or `undefined`. */
function sizeOfProblem(size: unknown, sizes: Readonly<Record<string, SizeLaw>>, owner: string): string | undefined {
  if (typeof size === "number") return finite(size) && size >= 0 ? undefined : `The ${owner} has a size that is not a finite number of days of 0 or more.`;
  if (typeof size === "string") return Object.hasOwn(sizes, size) ? undefined : `The ${owner} has the unknown size class ${size}.`;
  return `The ${owner} has a size that is not a class or a number.`;
}

/** This function gives the queue ids that the jobs and the streams name, in order of the first use. */
export function namedQueues(input: Pick<SimulationInput, "jobs" | "arrivals">): string[] {
  return [...new Set([...input.jobs.map((job) => job.queue ?? "work"), ...(input.arrivals ?? []).map((stream) => stream.queue ?? "work")])];
}

/** This function gives the tree of the queues of a simulation. */
export function simulationTree(input: SimulationInput): QueueTree {
  return input.tree ?? { queues: namedQueues(input).map((id) => ({ id, share: 1 })), spill: null };
}

/** This function gives the problems of the workers of an input. */
function workerProblems(workers: SimulationInput["workers"]): string[] {
  const count = (value: unknown): boolean => finite(value) && Number.isInteger(value) && value >= 0;
  if (typeof workers === "number") return count(workers) ? [] : ["The count of the workers is not a whole number of 0 or more."];
  if (!Array.isArray(workers) || workers.length === 0) return ["The workers are a count or a list of steps that is not empty."];
  const problems: string[] = [];
  if (workers[0]?.day !== 0) problems.push("The first step of the workers is at day 0.");
  workers.forEach((step, index) => {
    if (!finite(step.day) || step.day < 0) problems.push(`The step ${index} of the workers needs a finite day of 0 or more.`);
    else if (index > 0 && !(step.day > (workers[index - 1]?.day ?? Number.NaN))) problems.push(`The step ${index} of the workers is not after the step before it.`);
    if (!count(step.count)) problems.push(`The step ${index} of the workers needs a whole count of 0 or more.`);
  });
  return problems;
}

/** This function gives the problems of the review stage of an input. */
function reviewProblems(review: ReviewStage): string[] {
  const problems: string[] = [];
  const delay = lawProblem(review.delay, "of the review delay");
  if (delay !== undefined) problems.push(delay);
  const fix = lawProblem(review.fixDelay, "of the fix delay");
  if (fix !== undefined) problems.push(fix);
  if (!finite(review.fixChance) || review.fixChance < 0 || review.fixChance > 1) problems.push("The chance of a fix round is a number from 0 to 1.");
  const rounds = review.maxRounds;
  if (rounds !== undefined && !(finite(rounds) && Number.isInteger(rounds) && rounds >= 0)) problems.push("The most fix rounds is a whole number of 0 or more.");
  return problems;
}

/** This function gives the problems of the jobs of an input: their ids, sizes, values, days and dependencies. */
function jobProblemsOf(input: SimulationInput, sizes: Readonly<Record<string, SizeLaw>>): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const streams = (input.arrivals ?? []).map((stream) => `${stream.id}#`);
  for (const job of input.jobs) {
    if (typeof job.id !== "string" || job.id.trim() === "") {
      problems.push("A job needs an id.");
      continue;
    }
    if (ids.has(job.id)) problems.push(`The job ${job.id} is in the list two times.`);
    ids.add(job.id);
    if (streams.some((prefix) => job.id.startsWith(prefix))) problems.push(`The job ${job.id} has an id of the new jobs of a stream.`);
    const size = sizeOfProblem(job.size, sizes, `job ${job.id}`);
    if (size !== undefined) problems.push(size);
    if (job.value !== undefined && !finite(job.value)) problems.push(`The job ${job.id} has a value that is not a finite number.`);
    if (job.priority !== undefined && !finite(job.priority)) problems.push(`The job ${job.id} has a priority that is not a finite number.`);
    if (job.deadline !== undefined && !finite(job.deadline)) problems.push(`The job ${job.id} has a deadline that is not a finite day.`);
    if (job.since !== undefined && !finite(job.since)) problems.push(`The job ${job.id} has a since that is not a finite day.`);
    if (job.deps !== undefined && !Array.isArray(job.deps)) problems.push(`The job ${job.id} has dependencies that are not a list.`);
  }
  for (const job of input.jobs) {
    for (const dep of job.deps ?? []) {
      if (!ids.has(dep)) problems.push(`The job ${job.id} depends on the unknown job ${dep}.`);
      if (dep === job.id) problems.push(`The job ${job.id} depends on itself.`);
    }
  }
  const deps = new Map(input.jobs.map((job) => [job.id, (job.deps ?? []).filter((dep) => ids.has(dep) && dep !== job.id)]));
  for (const component of stronglyConnectedComponents(deps.keys(), (id) => deps.get(id) ?? [])) {
    if (component.length > 1) problems.push(`The jobs ${[...component].sort().join(", ")} depend on each other in a cycle.`);
  }
  return problems;
}

/** This function gives the problems of the speedup edges of an input. */
export function speedupProblems(input: Pick<SimulationInput, "jobs" | "arrivals" | "speedups">): string[] {
  const problems: string[] = [];
  const ids = new Set(input.jobs.map((job) => job.id));
  const queues = new Set(namedQueues(input));
  const groups = new Set([...input.jobs, ...(input.arrivals ?? [])].flatMap((each) => (each.group === undefined ? [] : [each.group])));
  for (const edge of input.speedups ?? []) {
    if (!ids.has(edge.job)) problems.push(`A speedup edge starts at the unknown job ${edge.job}.`);
    if (!finite(edge.factor) || edge.factor <= 0) problems.push(`The speedup edge of the job ${edge.job} needs a finite factor above 0.`);
    const target = edge.target as SpeedupTarget | undefined;
    if (target?.kind === "queue") {
      if (!queues.has(target.queue)) problems.push(`The speedup edge of the job ${edge.job} names the unknown queue ${target.queue}.`);
    } else if (target?.kind === "group") {
      if (!groups.has(target.group)) problems.push(`The speedup edge of the job ${edge.job} names the unknown group ${target.group}.`);
    } else if (target?.kind !== "workers" && target?.kind !== "review") problems.push(`The speedup edge of the job ${edge.job} has a target that is not workers, queue, group or review.`);
  }
  return problems;
}

/** This function gives the problems of the streams of an input. */
function streamProblems(input: SimulationInput, sizes: Readonly<Record<string, SizeLaw>>): string[] {
  const problems: string[] = [];
  const streams = new Set<string>();
  for (const stream of input.arrivals ?? []) {
    if (typeof stream.id !== "string" || stream.id.trim() === "") problems.push("A stream of new jobs needs an id.");
    else if (streams.has(stream.id)) problems.push(`The stream ${stream.id} is in the list two times.`);
    streams.add(stream.id);
    if (!finite(stream.rate) || stream.rate < 0) problems.push(`The stream ${stream.id} needs a finite rate of 0 or more.`);
    const size = sizeOfProblem(stream.size, sizes, `stream ${stream.id}`);
    if (size !== undefined) problems.push(size);
    if (stream.value !== undefined && !finite(stream.value)) problems.push(`The stream ${stream.id} has a value that is not a finite number.`);
    if (stream.priority !== undefined && !finite(stream.priority)) problems.push(`The stream ${stream.id} has a priority that is not a finite number.`);
  }
  return problems;
}

/** This function gives the problems of the numbers of the run: the horizon, the runs, the seed and the windows. */
function runProblems(input: SimulationInput): string[] {
  const problems: string[] = [];
  if (!finite(input.horizonDays) || input.horizonDays <= 0) problems.push("The horizon needs a finite count of days above 0.");
  if (!(finite(input.runs) && Number.isInteger(input.runs) && input.runs >= 1 && input.runs <= SIMULATION_MAX_RUNS)) problems.push(`The count of the runs is a whole number from 1 to ${SIMULATION_MAX_RUNS}.`);
  if (!finite(input.seed)) problems.push("The seed is not a finite number.");
  if (input.worthDays !== undefined && !(finite(input.worthDays) && input.worthDays > 0)) problems.push("The days of the worth are a finite number above 0.");
  if (input.window !== undefined && !(finite(input.window) && Number.isInteger(input.window) && input.window >= 1)) problems.push("The window is a whole number of days of 1 or more.");
  const ids = new Set(input.jobs.map((job) => job.id));
  for (const id of input.worthOf ?? []) if (!ids.has(id)) problems.push(`The worth is for the unknown job ${id}.`);
  return problems;
}

/**
 * This function gives the problems of the input of a simulation. An empty list tells that the input is good.
 *
 * It examines the size laws, the jobs and their dependencies. An unknown job or a cycle is a problem.
 * It also examines the workers, the review stage, the speedup edges, the streams, the numbers of the run, the policy and the tree.
 *
 * @param input - The input of the simulation.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 */
export function simulationProblems(input: SimulationInput, registry: PolicyRegistry = POLICIES): string[] {
  if (typeof input !== "object" || input === null) return ["The input is not an object."];
  if (!Array.isArray(input.jobs)) return ["The jobs of the input are not a list."];
  const sizes = input.sizes ?? {};
  const problems: string[] = [];
  for (const [key, law] of Object.entries(sizes)) {
    const problem = lawProblem(law, `of the size class ${key}`);
    if (problem !== undefined) problems.push(problem);
  }
  problems.push(...jobProblemsOf(input, sizes), ...workerProblems(input.workers), ...speedupProblems(input), ...streamProblems(input, sizes), ...runProblems(input));
  if (input.review !== undefined) problems.push(...reviewProblems(input.review));
  problems.push(...policyProblems(input.policy, registry));
  if (problems.length > 0) return problems;
  // The tree must hold each queue of the jobs and of the streams. A state with one job of each queue lets the check of the state find a missing queue.
  const probe: SchedulerState = {
    resources: [{ id: SIMULATION_WORKERS, capacity: 1 }],
    tree: simulationTree(input),
    waiting: namedQueues(input).map((queue, index) => ({ id: `queue ${index}`, queue, size: 1, needs: { [SIMULATION_WORKERS]: 1 }, deps: [], priority: 0, affinity: null, since: 0 })),
    running: [],
    ended: [],
    warm: [],
    seed: 0,
    ticks: 0,
  };
  return stateProblems(probe);
}
