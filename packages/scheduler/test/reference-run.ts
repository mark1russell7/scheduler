/**
 * The reference run of a simulation: the run of the release 0.2.1, with no change of its steps.
 *
 * - Each run starts at the time 0, and each clock step calls the general tick of the engine on the whole state.
 * - The property tests compare the runs of the simulator with it, byte for byte. The speed gate of the bench reads its time.
 * - Do not make this file faster, and do not change its results. It has the rules in their simple form.
 */
import { deriveSeed, random } from "@mark1russell7/rigor-generators";
import type { Job, SchedulerState } from "../src/model.ts";
import type { ResolvedPolicy } from "../src/policy.ts";
import { applyEvent } from "../src/replay.ts";
import { sizeQuantile, type JobSize } from "../src/size.ts";
import { TICK_RULES, tickWith } from "../src/tick.ts";
import { SIMULATION_DAY_MS, SIMULATION_WORKERS, simulationTree, type SimulationInput, type SizeLaw, type Speedup, type WorkerStep } from "../src/simulate/input.ts";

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
      needs: { [SIMULATION_WORKERS]: 1 },
      deps: (job.deps ?? []).map(shipKey),
      priority: job.priority ?? 0,
      affinity: null,
      since: (job.since ?? 0) * SIMULATION_DAY_MS,
      ...(job.deadline === undefined ? {} : { deadline: job.deadline * SIMULATION_DAY_MS }),
    },
  }));
  const steps = typeof input.workers === "number" ? [{ day: 0, count: input.workers }] : input.workers;
  return { input, jobs, horizonEnd: input.horizonDays * SIMULATION_DAY_MS, steps };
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
        const job: Job = { id, queue: stream.queue ?? "work", size: sizeOf(stream.size, input), needs: { [SIMULATION_WORKERS]: 1 }, deps: [], priority: stream.priority ?? 0, affinity: null, since: at };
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
  const byId = new Map(plan.jobs.map((job) => [job.id, job]));
  const ends = new Map<string, number>();
  const starts = new Map<string, number>();
  const ships = new Map<string, number>();
  const outside = new Map<string, number>();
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
  let state: SchedulerState = {
    resources: [{ id: SIMULATION_WORKERS, capacity: workersAt(plan.steps, 0) }],
    tree: simulationTree(input),
    waiting: plan.jobs.map((job) => job.job),
    running: [],
    ended: [],
    warm: [],
    seed: deriveSeed(seed, "ticks"),
    ticks: 0,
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
      if (run.id !== mode.inert) outside.set(shipKey(run.id), ship);
    }
    while (next < incoming.length && (incoming[next]?.at ?? Number.POSITIVE_INFINITY) <= now) {
      const arrival = incoming[next++] as (typeof incoming)[number];
      jobs.push(arrival.job);
      byId.set(arrival.job.id, arrival.job);
      state = { ...state, waiting: [...state.waiting, arrival.job.job] };
    }
    const workers = workersAt(plan.steps, now);
    if (state.resources[0]?.capacity !== workers) state = applyEvent(state, { type: "capacity", at: now, resource: SIMULATION_WORKERS, capacity: workers });
    if (now < plan.horizonEnd && state.waiting.length > 0) {
      const first = mode.first === undefined ? undefined : state.waiting.find((job) => job.id === mode.first);
      if (first !== undefined) {
        const result = tickWith({ ...state, waiting: [first] }, policy, now, TICK_RULES, { limit: 1, outside });
        start(result.picks, now);
        if (result.picks.length > 0) state = { ...result.state, waiting: state.waiting.filter((job) => job.id !== first.id) };
      }
      const result = tickWith(state, policy, now, TICK_RULES, { outside });
      start(result.picks, now);
      state = result.state;
    }
    // A pick with a work time of 0 ends at `now`, so the clock stays for one more round.
    let later = Number.POSITIVE_INFINITY;
    for (const run of state.running) later = Math.min(later, ends.get(run.job.id) ?? Number.POSITIVE_INFINITY);
    // The clock also stops at the ship of an inert job, so the run with the job and the run with the inert job have the same ticks.
    for (const ship of ships.values()) if (ship > now) later = Math.min(later, ship);
    const arrival = incoming[next];
    if (arrival !== undefined) later = Math.min(later, arrival.at);
    for (const step of plan.steps) if (step.day * SIMULATION_DAY_MS > now) later = Math.min(later, step.day * SIMULATION_DAY_MS);
    if (!Number.isFinite(later) || later >= plan.horizonEnd) break;
    now = later;
  }
  const shipped = new Map([...ships].filter(([, ship]) => ship < plan.horizonEnd));
  return { starts, ships: shipped, jobs };
}
