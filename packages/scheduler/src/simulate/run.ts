/**
 * One run of a simulation: the engine ticks on a clock, with seeded draws of the work times, the review delays and the
 * new jobs. The function is pure. The same plan, seed and policy give the same ship times.
 */
import { deriveSeed, random } from "@mark1russell7/rigor-generators";
import type { Job, SchedulerState } from "../model.ts";
import type { ResolvedPolicy } from "../policy.ts";
import { applyEvent } from "../replay.ts";
import { sizeQuantile, type JobSize } from "../size.ts";
import { TICK_RULES, tickWith } from "../tick.ts";
import { OpenIndex, type OpenJobs } from "./open-index.ts";
import { SIMULATION_DAY_MS, SIMULATION_WORKERS, simulationTree, type SimulationInput, type SizeLaw, type Speedup, type WorkerStep } from "./input.ts";

/** The facts of one job of a run. */
export interface PlannedJob {
  readonly id: string;
  /** The job of the engine. Its dependencies are the ship keys of the dependencies of the simulation job. */
  readonly job: Job;
  readonly value: number;
  readonly group: string | undefined;
  /** The ids of the dependencies, as the simulation job gives them. */
  readonly deps: readonly string[];
}

/** The facts of an input that each run reads. */
export interface RunPlan {
  readonly input: SimulationInput;
  readonly jobs: readonly PlannedJob[];
  /** The jobs of the start by id. */
  readonly byId: ReadonlyMap<string, PlannedJob>;
  readonly horizonEnd: number;
  readonly steps: readonly WorkerStep[];
}

/** The two changes of a run that the worth reads. */
export interface RunMode {
  /** A job that starts before each pick of the policy, as soon as it is ready and a worker is free. */
  readonly first?: string | undefined;
  /** A job that gives no value, opens no dependent job and starts no speedup. It still takes its work time. */
  readonly inert?: string | undefined;
}

/** The result of one run. */
export interface RunOutcome {
  /** The start of the work of each job that a worker took before the horizon, in milliseconds from the start. */
  readonly starts: ReadonlyMap<string, number>;
  /** The ship time of each job that ships before the horizon, in milliseconds from the start. */
  readonly ships: ReadonlyMap<string, number>;
  /** Each job of the run: the jobs of the start, then the new jobs in the order of their arrival. */
  readonly jobs: readonly PlannedJob[];
}

/** The needs of each job of a simulation. The jobs have one object, so the start gate reads it one time. */
const ONE_WORKER: Job["needs"] = { [SIMULATION_WORKERS]: 1 };

/** This function gives the key of the ship of a job. The jobs of the engine depend on these keys, which are outside the state. */
export function shipKey(id: string): string {
  return `ship ${id}`;
}

/** This function gives the law of sizes of the engine for a size class or a fixed size. */
function sizeOf(size: string | number, input: SimulationInput): JobSize {
  if (typeof size === "number") return size;
  const law = input.sizes?.[size] as SizeLaw;
  return { family: "lognormal", mu: Math.log(law.median), sigma: law.spread };
}

/** This function gives the plan of an input. Check the input first with `simulationProblems`. */
export function runPlan(input: SimulationInput): RunPlan {
  const jobs = input.jobs.map((job): PlannedJob => ({
    id: job.id,
    value: job.value ?? 0,
    group: job.group,
    deps: job.deps ?? [],
    job: {
      id: job.id,
      queue: job.queue ?? "work",
      size: sizeOf(job.size, input),
      needs: ONE_WORKER,
      deps: (job.deps ?? []).map(shipKey),
      priority: job.priority ?? 0,
      affinity: null,
      since: (job.since ?? 0) * SIMULATION_DAY_MS,
      ...(job.deadline === undefined ? {} : { deadline: job.deadline * SIMULATION_DAY_MS }),
    },
  }));
  const steps = typeof input.workers === "number" ? [{ day: 0, count: input.workers }] : input.workers;
  return { input, jobs, byId: new Map(jobs.map((job) => [job.id, job])), horizonEnd: input.horizonDays * SIMULATION_DAY_MS, steps };
}

/** This function gives the new jobs of each stream of a run, in the order of their arrival times. */
function arrivals(plan: RunPlan, seed: number): { readonly at: number; readonly job: PlannedJob }[] {
  const input = plan.input;
  const list: { readonly at: number; readonly job: PlannedJob }[] = [];
  const days = Math.ceil(input.horizonDays);
  for (const stream of input.arrivals ?? []) {
    const whole = Math.floor(stream.rate);
    for (let day = 0; day < days; day++) {
      const r = random(deriveSeed(seed, `arrive ${stream.id} ${day}`));
      const count = whole + (r.chance(stream.rate - whole) ? 1 : 0);
      for (let index = 0; index < count; index++) {
        const at = (day + r.next()) * SIMULATION_DAY_MS;
        if (at >= plan.horizonEnd) continue;
        const id = `${stream.id}#${day}.${index}`;
        const job: Job = { id, queue: stream.queue ?? "work", size: sizeOf(stream.size, input), needs: ONE_WORKER, deps: [], priority: stream.priority ?? 0, affinity: null, since: at };
        list.push({ at, job: { id, job, value: stream.value ?? 0, group: stream.group, deps: [] } });
      }
    }
  }
  return list.sort((a, b) => a.at - b.at || (a.job.id < b.job.id ? -1 : 1));
}

/** This function gives the count of the workers at a time. */
function workersAt(steps: readonly WorkerStep[], now: number): number {
  let count = 0;
  for (const step of steps) if (step.day * SIMULATION_DAY_MS <= now) count = step.count;
  return count;
}

/** This function tells if a speedup edge applies to the work of a job. */
function appliesTo(edge: Speedup, job: PlannedJob): boolean {
  const target = edge.target;
  if (target.kind === "workers") return true;
  if (target.kind === "queue") return job.job.queue === target.queue;
  if (target.kind === "group") return job.group === target.group;
  return false;
}

/** This function gives one draw of a lognormal law from a uniform number. */
function lawDraw(law: SizeLaw, u: number): number {
  return sizeQuantile({ family: "lognormal", mu: Math.log(law.median), sigma: law.spread }, u);
}

/**
 * This function does one run of a plan with a seed and a policy. Each job gets its draws from the seed and its id.
 * Thus a run with one job more or less keeps the draws of the other jobs.
 *
 * - At each time, the jobs whose work ends at that time end first. The ship time of each one is its end plus the review.
 * - Then the new jobs of that time wait, and the count of the workers changes by its steps.
 * - Then the free workers pick: the job `first` of the mode first, then the jobs that the policy picks.
 * - Then the clock moves to the next end, ship, new job or step of the workers, before the horizon.
 */
export function runOnce(plan: RunPlan, seed: number, policy: ResolvedPolicy, mode: RunMode = {}): RunOutcome {
  const input = plan.input;
  const speedups = (input.speedups ?? []).filter((edge) => edge.job !== mode.inert);
  const review = input.review;
  const incoming = arrivals(plan, seed);
  const jobs: PlannedJob[] = [...plan.jobs];
  const byId = new Map(plan.byId);
  const ends = new Map<string, number>();
  const starts = new Map<string, number>();
  const ships = new Map<string, number>();
  // The ships after the clock. The clock stops at each of them.
  let coming: number[] = [];
  const index = new OpenIndex();
  index.add(plan.jobs.map((job) => job.job));
  const factor = (now: number, test: (edge: Speedup) => boolean): number =>
    speedups.reduce((product, edge) => {
      const shipped = ships.get(edge.job);
      return shipped !== undefined && shipped <= now && test(edge) ? product * edge.factor : product;
    }, 1);
  const workMs = (job: PlannedJob, now: number): number => {
    const u = random(deriveSeed(seed, `size ${job.id}`)).next();
    return (sizeQuantile(job.job.size, u) * SIMULATION_DAY_MS) / factor(now, (edge) => appliesTo(edge, job));
  };
  const reviewMs = (job: PlannedJob, end: number): number => {
    if (review === undefined) return 0;
    const r = random(deriveSeed(seed, `review ${job.id}`));
    let days = lawDraw(review.delay, r.next());
    for (let round = 0; round < (review.maxRounds ?? 3) && r.chance(review.fixChance); round++) days += lawDraw(review.fixDelay, r.next());
    return (days * SIMULATION_DAY_MS) / factor(end, (edge) => edge.target.kind === "review");
  };
  const start = (picked: readonly { readonly job: string }[], now: number): void => {
    for (const pick of picked) {
      const job = byId.get(pick.job);
      if (job === undefined) continue;
      starts.set(job.id, now);
      ends.set(job.id, now + workMs(job, now));
    }
  };
  // The state holds the running and the ended jobs. The jobs that wait are in the index, and each tick gets the open ones.
  let state: SchedulerState = {
    resources: [{ id: SIMULATION_WORKERS, capacity: workersAt(plan.steps, 0) }],
    tree: simulationTree(input),
    waiting: [],
    running: [],
    ended: [],
    warm: [],
    seed: deriveSeed(seed, "ticks"),
    ticks: 0,
  };
  // This function does one tick and starts its picks. Each job takes one worker, so `limit` is at most the count of the free workers.
  // Thus the tick asks the policy only for a job that a worker can take, and it stops with no last gate.
  const tickAt = ({ jobs: waiting, open }: OpenJobs, now: number, limit: number): SchedulerState => {
    if (limit <= 0 || open.length === 0) return { ...state, ticks: state.ticks + 1 };
    const result = tickWith({ ...state, waiting }, policy, now, TICK_RULES, { open, limit });
    start(result.picks, now);
    for (const pick of result.picks) index.start(pick.job);
    return { ...result.state, waiting: [] };
  };
  let next = 0;
  let now = 0;
  for (;;) {
    const due = state.running
      .map((run, index) => ({ id: run.job.id, end: ends.get(run.job.id) ?? Number.POSITIVE_INFINITY, index }))
      .filter((run) => run.end <= now)
      .sort((a, b) => a.end - b.end || a.index - b.index);
    for (const run of due) {
      state = applyEvent(state, { type: "end", at: run.end, job: run.id });
      const job = byId.get(run.id) as PlannedJob;
      const ship = run.end + reviewMs(job, run.end);
      ships.set(run.id, ship);
      coming.push(ship);
      if (run.id !== mode.inert) index.ship(shipKey(run.id), ship);
    }
    while (next < incoming.length && (incoming[next]?.at ?? Number.POSITIVE_INFINITY) <= now) {
      const arrival = incoming[next++] as (typeof incoming)[number];
      jobs.push(arrival.job);
      byId.set(arrival.job.id, arrival.job);
      index.add([arrival.job.job]);
    }
    const workers = workersAt(plan.steps, now);
    if (state.resources[0]?.capacity !== workers) state = applyEvent(state, { type: "capacity", at: now, resource: SIMULATION_WORKERS, capacity: workers });
    if (now < plan.horizonEnd && index.waiting > 0) {
      const free = (): number => workers - state.running.length;
      const place = mode.first === undefined || starts.has(mode.first) || free() <= 0 ? -1 : index.at(now).jobs.findIndex((job) => job.id === mode.first);
      if (place >= 0) {
        const { jobs: waiting, open } = index.at(now);
        const after = tickAt({ jobs: waiting, open: open.slice(place, place + 1) }, now, 1);
        // A tick of the policy that does not take the job does not count.
        if (after.running.length > state.running.length) state = after;
      }
      state = tickAt(index.at(now), now, free());
    }
    // A pick with a work time of 0 ends at `now`, so the clock stays for one more round.
    let later = Number.POSITIVE_INFINITY;
    for (const run of state.running) later = Math.min(later, ends.get(run.job.id) ?? Number.POSITIVE_INFINITY);
    // The clock also stops at the ship of an inert job, so the run with the job and the run with the inert job have the same ticks.
    const time = now;
    coming = coming.filter((ship) => ship > time);
    for (const ship of coming) later = Math.min(later, ship);
    const arrival = incoming[next];
    if (arrival !== undefined) later = Math.min(later, arrival.at);
    for (const step of plan.steps) if (step.day * SIMULATION_DAY_MS > now) later = Math.min(later, step.day * SIMULATION_DAY_MS);
    if (!Number.isFinite(later) || later >= plan.horizonEnd) break;
    now = later;
  }
  const shipped = new Map([...ships].filter(([, ship]) => ship < plan.horizonEnd));
  return { starts, ships: shipped, jobs };
}
