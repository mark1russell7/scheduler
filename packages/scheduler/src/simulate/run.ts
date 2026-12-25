/**
 * One run of a simulation: the engine ticks on a clock, with seeded draws of the work times, the review delays and the
 * new jobs. The functions are pure. The same plan, seed and policy give the same ship times.
 *
 * - Each job of a simulation takes one worker, and it has no parent, no group and no claim. Thus each open job can start while a
 *   worker is free. A tick of a run then asks the policy with no start gate, and it gives the policy the same view as `tick`.
 * - A run that differs from another one only after some time does not start at the time 0. It starts from a copy of the other run
 *   at the first fact that differs. `runOnce` gives the base run with each such run.
 */
import { deriveSeed, random } from "@mark1russell7/rigor-generators";
import type { EndedJob, Job, QueueTree, RunningJob } from "../model.ts";
import type { PolicyView, ResolvedPolicy } from "../policy.ts";
import { sizeQuantile, type JobSize } from "../size.ts";
import { OpenIndex } from "./open-index.ts";
import { SIMULATION_DAY_MS, SIMULATION_WORKERS, simulationTree, type SimulationInput, type SizeLaw, type Speedup, type WorkerStep } from "./input.ts";

/** The facts of one job of a run. */
export interface PlannedJob {
  readonly id: string;
  /** The job of the engine. Its dependencies are the ship keys of the dependencies of the simulation job. */
  readonly job: Job;
  /** The key of the ship of the job. */
  readonly key: string;
  readonly value: number;
  readonly group: string | undefined;
  /** The places of the dependencies in the list of the jobs, in the order of the simulation job. */
  readonly deps: readonly number[];
}

/** A speedup edge of a run, with the place of its job in the list of the jobs. */
export interface PlannedEdge {
  readonly place: number;
  readonly factor: number;
  readonly target: Speedup["target"];
}

/** The facts of an input that each run reads. The place of a job is its position in the list `jobs`. */
export interface RunPlan {
  readonly input: SimulationInput;
  readonly jobs: readonly PlannedJob[];
  /** The place of each job of the start, by id. */
  readonly placeOf: ReadonlyMap<string, number>;
  readonly edges: readonly PlannedEdge[];
  readonly tree: QueueTree;
  /** The index of the open jobs at the start. Each run starts from a copy. */
  readonly index: OpenIndex;
  readonly horizonEnd: number;
  readonly steps: readonly WorkerStep[];
}

/** The result of one run. Each list has one entry for each job of `jobs`, in the same order. A list can have more entries, for the new jobs after the horizon. */
export interface RunOutcome {
  /** The start of the work of each job that a worker took before the horizon, in milliseconds from the start. */
  readonly starts: readonly (number | undefined)[];
  /** The ship time of each job that ships before the horizon, in milliseconds from the start. */
  readonly ships: readonly (number | undefined)[];
  /** Each job of the run: the jobs of the start, then the new jobs in the order of their arrival. */
  readonly jobs: readonly PlannedJob[];
}

/** The runs that share their first part with the base run. */
export interface RunAsk {
  /** Lists of speedup edges. Each list gives one more run, with these edges in place of the edges of the plan. */
  readonly edges?: readonly (readonly PlannedEdge[])[] | undefined;
  /** The places of the jobs that get the two runs of the worth. */
  readonly worthOf?: readonly number[] | undefined;
}

/** The two runs of the worth of one job. */
export interface WorthRuns {
  /** The run in which the job starts before each pick of the policy, as soon as it is ready and a worker is free. */
  readonly first: RunOutcome;
  /** The same run, but the job is inert: it opens no dependent job and starts no speedup. It still takes its work time. */
  readonly inert: RunOutcome;
}

/** The base run, and the runs that share its first part. A run with no fact that differs is the same object as its base. */
export interface RunFamily {
  readonly base: RunOutcome;
  /** The run of each list of edges, in the order of the ask. */
  readonly edges: readonly RunOutcome[];
  /** The two runs of each job of `worthOf`, in the order of the ask. */
  readonly worth: readonly WorthRuns[];
}

/** The needs of each job of a simulation. */
const ONE_WORKER: Job["needs"] = { [SIMULATION_WORKERS]: 1 };

/** This function gives the key of the ship of a job. The jobs of the engine depend on these keys, which are outside the state. */
export function shipKey(id: string): string {
  return `ship ${id}`;
}

/** This function gives the sizes of the engine for the size classes and the fixed sizes of an input. The jobs of one class have one law object. */
function sizeReader(input: SimulationInput): (size: string | number) => JobSize {
  const laws = new Map<string, JobSize>();
  return (size) => {
    if (typeof size === "number") return size;
    let law = laws.get(size);
    if (law === undefined) {
      const { median, spread } = input.sizes?.[size] as SizeLaw;
      laws.set(size, (law = { family: "lognormal", mu: Math.log(median), sigma: spread }));
    }
    return law;
  };
}

/** This function gives the edges of a list of speedups. Each speedup names a job of the start. */
export function plannedEdges(placeOf: ReadonlyMap<string, number>, speedups: readonly Speedup[]): PlannedEdge[] {
  return speedups.map(({ job, factor, target }) => ({ place: placeOf.get(job) as number, factor, target }));
}

/** This function gives the plan of an input. Check the input first with `simulationProblems`. */
export function runPlan(input: SimulationInput): RunPlan {
  const placeOf = new Map(input.jobs.map((job, place) => [job.id, place]));
  const sizeOf = sizeReader(input);
  const jobs = input.jobs.map((job): PlannedJob => ({
    id: job.id,
    key: shipKey(job.id),
    value: job.value ?? 0,
    group: job.group,
    deps: (job.deps ?? []).map((dep) => placeOf.get(dep) as number),
    job: {
      id: job.id,
      queue: job.queue ?? "work",
      size: sizeOf(job.size),
      needs: ONE_WORKER,
      deps: (job.deps ?? []).map(shipKey),
      priority: job.priority ?? 0,
      affinity: null,
      since: (job.since ?? 0) * SIMULATION_DAY_MS,
      ...(job.deadline === undefined ? {} : { deadline: job.deadline * SIMULATION_DAY_MS }),
    },
  }));
  const steps = typeof input.workers === "number" ? [{ day: 0, count: input.workers }] : input.workers;
  const index = new OpenIndex();
  index.add(jobs.map((job) => job.job));
  return { input, jobs, placeOf, edges: plannedEdges(placeOf, input.speedups ?? []), tree: simulationTree(input), index, horizonEnd: input.horizonDays * SIMULATION_DAY_MS, steps };
}

/** One new job of a run, with the time of its arrival. */
interface Arrival {
  readonly at: number;
  readonly job: PlannedJob;
}

/** This function gives the new jobs of each stream of a run, in the order of their arrival times. */
function arrivals(plan: RunPlan, seed: number): Arrival[] {
  const input = plan.input;
  const list: Arrival[] = [];
  const days = Math.ceil(input.horizonDays);
  const sizeOf = sizeReader(input);
  for (const stream of input.arrivals ?? []) {
    const whole = Math.floor(stream.rate);
    for (let day = 0; day < days; day++) {
      const r = random(deriveSeed(seed, `arrive ${stream.id} ${day}`));
      const count = whole + (r.chance(stream.rate - whole) ? 1 : 0);
      for (let index = 0; index < count; index++) {
        const at = (day + r.next()) * SIMULATION_DAY_MS;
        if (at >= plan.horizonEnd) continue;
        const id = `${stream.id}#${day}.${index}`;
        const job: Job = { id, queue: stream.queue ?? "work", size: sizeOf(stream.size), needs: ONE_WORKER, deps: [], priority: stream.priority ?? 0, affinity: null, since: at };
        list.push({ at, job: { id, job, key: shipKey(id), value: stream.value ?? 0, group: stream.group, deps: [] } });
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

/** The kind of a work time that a speedup edge can change: the work of a job, or its review. */
type Stage = "work" | "review";

/** This function tells if a speedup edge applies to a stage of a job. */
function appliesTo({ target }: PlannedEdge, job: PlannedJob, stage: Stage): boolean {
  if (stage === "review") return target.kind === "review";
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
 * The draws of one seed: the work time and the review delay of each job before a speedup, in milliseconds. Each job gets its
 * draws from the seed and its id. Thus a run with one job more or less keeps the draws of the other jobs.
 * All runs of a family read these draws, and each draw is made one time.
 */
class Draws {
  /** The jobs of the start, then the new jobs in the order of their arrival. */
  readonly jobs: readonly PlannedJob[];
  readonly incoming: readonly Arrival[];
  /** The place of each new job, by id. */
  readonly newPlaces: ReadonlyMap<string, number>;
  readonly tickSeed: number;
  readonly #seed: number;
  readonly #review: SimulationInput["review"];
  readonly #work: (number | undefined)[];
  readonly #delay: (number | undefined)[];

  constructor(plan: RunPlan, seed: number) {
    this.incoming = arrivals(plan, seed);
    this.jobs = this.incoming.length === 0 ? plan.jobs : [...plan.jobs, ...this.incoming.map((arrival) => arrival.job)];
    this.newPlaces = new Map(this.incoming.map((arrival, index) => [arrival.job.id, plan.jobs.length + index]));
    this.tickSeed = deriveSeed(seed, "ticks");
    this.#work = new Array<undefined>(this.jobs.length).fill(undefined);
    this.#delay = this.#work.slice();
    this.#seed = seed;
    this.#review = plan.input.review;
  }

  /** This function gives the time of a stage of the job at a place, before a speedup. */
  at(stage: Stage, place: number): number {
    return stage === "work" ? (this.#work[place] ??= this.#workOf(place)) : (this.#delay[place] ??= this.#delayOf(place));
  }

  #workOf(place: number): number {
    const { id, job } = this.jobs[place] as PlannedJob;
    return sizeQuantile(job.size, random(deriveSeed(this.#seed, `size ${id}`)).next()) * SIMULATION_DAY_MS;
  }

  #delayOf(place: number): number {
    const review = this.#review;
    if (review === undefined) return 0;
    const r = random(deriveSeed(this.#seed, `review ${(this.jobs[place] as PlannedJob).id}`));
    let days = lawDraw(review.delay, r.next());
    for (let round = 0; round < (review.maxRounds ?? 3) && r.chance(review.fixChance); round++) days += lawDraw(review.fixDelay, r.next());
    return days * SIMULATION_DAY_MS;
  }
}

/** One waiting run of a family. It takes the state of its base until a fact differs. */
interface Branch {
  /** The edges of the run. */
  readonly edges: readonly PlannedEdge[];
  /** This function gets the run at the first fact that differs. It goes on from there. */
  readonly fork: (run: Run) => void;
}

/** The ends of a clock step, from the place `from` of the list. */
interface EndEntry {
  readonly part: "ends";
  readonly ends: readonly number[];
  readonly from: number;
}

/** The picks of a tick that did not start their work yet, from the place `from` of the list. */
interface StartEntry {
  readonly part: "starts";
  readonly picks: readonly number[];
  readonly from: number;
  /** With `true`, the tick is the tick of the forced job, and the tick of the policy comes after it. */
  readonly forced: boolean;
}

/** The part of a clock step at which a copy of a run starts. Without an entry, the copy does the clock step again, and its ended jobs do not end again. */
type Entry = EndEntry | StartEntry;

/** The facts in which a copy of a run differs from the run. */
interface Changes {
  readonly edges?: readonly PlannedEdge[];
  readonly forced?: number;
  readonly inert?: number;
}

/**
 * The state of one run. The order of each clock step:
 *
 * 1. The jobs whose work ends at that time end first. The ship time of each one is its end plus the review.
 * 2. The new jobs of that time wait, and the count of the workers changes by its steps.
 * 3. The free workers pick: the forced job first, then the jobs that the policy picks.
 * 4. The clock moves to the next end, ship, new job or step of the workers, before the horizon.
 */
class Run {
  readonly #plan: RunPlan;
  readonly #draws: Draws;
  readonly #policy: ResolvedPolicy;
  readonly #edges: readonly PlannedEdge[];
  /** The place of the job that starts before each pick of the policy. */
  readonly #forced: number | undefined;
  /** The place of the job that opens no dependent job and starts no speedup. */
  readonly #inert: number | undefined;
  readonly #starts: (number | undefined)[];
  readonly #ships: (number | undefined)[];
  readonly #index: OpenIndex;
  #running: readonly RunningJob[];
  /** The place and the end of the work of each running job, in the order of `#running`. */
  readonly #places: number[];
  readonly #ends: number[];
  #ended: readonly EndedJob[];
  /** The ships after the clock. The clock stops at each of them, also at the ship of an inert job. */
  #coming: number[];
  #workers: number;
  #resources: PolicyView["resources"];
  #ticks: number;
  #next: number;
  #now: number;
  /** The runs that take the state of this run until a speedup of a stage differs. */
  #branches: Branch[] = [];
  /** The jobs of the worth. The two runs of a job leave this run when the job can start. */
  #worth = new Map<number, (run: Run) => void>();
  /** This function gets a copy of this run in which the forced job is inert, at the end of its work. */
  #inertFork: ((run: Run) => void) | undefined;

  constructor(plan: RunPlan, draws: Draws, policy: ResolvedPolicy, from?: Run, changes: Changes = {}) {
    this.#plan = plan;
    this.#draws = draws;
    this.#policy = policy;
    if (from === undefined) {
      this.#edges = plan.edges;
      // Each list has its full length from the start, because a list with a far place and no places before it is slow.
      this.#starts = new Array<undefined>(draws.jobs.length).fill(undefined);
      this.#ships = this.#starts.slice();
      this.#index = new OpenIndex(plan.index);
      this.#running = [];
      this.#places = [];
      this.#ends = [];
      this.#ended = [];
      this.#coming = [];
      this.#workers = workersAt(plan.steps, 0);
      this.#resources = [{ id: SIMULATION_WORKERS, capacity: this.#workers }];
      this.#ticks = 0;
      this.#next = 0;
      this.#now = 0;
      return;
    }
    this.#edges = changes.edges ?? from.#edges;
    this.#forced = changes.forced ?? from.#forced;
    this.#inert = changes.inert ?? from.#inert;
    this.#starts = from.#starts.slice();
    this.#ships = from.#ships.slice();
    this.#index = new OpenIndex(from.#index);
    this.#running = from.#running;
    this.#places = from.#places.slice();
    this.#ends = from.#ends.slice();
    this.#ended = from.#ended;
    this.#coming = from.#coming.slice();
    this.#workers = from.#workers;
    this.#resources = from.#resources;
    this.#ticks = from.#ticks;
    this.#next = from.#next;
    this.#now = from.#now;
  }

  /** This function gives the result of the run at the horizon. */
  outcome(): RunOutcome {
    const end = this.#plan.horizonEnd;
    const count = this.#plan.jobs.length + this.#next;
    const { jobs } = this.#draws;
    return { starts: this.#starts, ships: this.#ships.map((ship) => (ship !== undefined && ship < end ? ship : undefined)), jobs: count === jobs.length ? jobs : jobs.slice(0, count) };
  }

  /** This function adds a run with other speedup edges. It leaves this run at the first stage that gets another speedup. */
  branch(edges: readonly PlannedEdge[], fork: (run: Run) => void): void {
    this.#branches.push({ edges, fork });
  }

  /** This function adds a run in which one job starts before each pick of the policy. It leaves this run when the job can start. */
  force(place: number, fork: (run: Run) => void): void {
    this.#worth.set(place, fork);
  }

  /** This function adds a run in which the forced job of this run is inert. It leaves this run at the end of the work of the job. */
  neutral(fork: (run: Run) => void): void {
    this.#inertFork = fork;
  }

  /** This function runs the clock to the horizon. A copy of a run gives the part of the clock step at which it starts. */
  go(entry?: Entry): void {
    if (entry?.part === "starts") {
      this.#start(entry.picks, entry.from, entry.forced);
      if (entry.forced) this.#fill();
    } else {
      if (entry?.part === "ends") this.#end(entry.ends, entry.from);
      this.#arrive();
      this.#pick();
    }
    while (this.#advance()) {
      this.#end(this.#due(), 0);
      this.#arrive();
      this.#pick();
    }
  }

  #copy(changes: Changes): Run {
    return new Run(this.#plan, this.#draws, this.#policy, this, changes);
  }

  /** This function gives the product of the factors of the edges that apply to a stage of a job at a time. */
  #factor(edges: readonly PlannedEdge[], job: PlannedJob, stage: Stage, at: number): number {
    let product = 1;
    for (const edge of edges) {
      if (edge.place === this.#inert) continue;
      const ship = this.#ships[edge.place];
      if (ship !== undefined && ship <= at && appliesTo(edge, job, stage)) product *= edge.factor;
    }
    return product;
  }

  /** This function gives the time of a stage of a job at a time. Before it, each branch with another speedup of the stage leaves this run. */
  #time(place: number, stage: Stage, at: number, entry: () => Entry): number {
    const job = this.#draws.jobs[place] as PlannedJob;
    const factor = this.#factor(this.#edges, job, stage, at);
    if (this.#branches.length > 0) {
      const leaves = this.#branches.filter((branch) => this.#factor(branch.edges, job, stage, at) !== factor);
      if (leaves.length > 0) {
        this.#branches = this.#branches.filter((branch) => !leaves.includes(branch));
        for (const { edges, fork } of leaves) {
          const run = this.#copy({ edges });
          run.go(entry());
          fork(run);
        }
      }
    }
    return this.#draws.at(stage, place) / factor;
  }

  /** This function gives the places of the running jobs whose work ends at the clock or before, in the order of their ends. */
  #due(): number[] {
    const due: { readonly place: number; readonly end: number; readonly index: number }[] = [];
    this.#ends.forEach((end, index) => {
      if (end <= this.#now) due.push({ place: this.#places[index] as number, end, index });
    });
    if (due.length > 1) due.sort((a, b) => a.end - b.end || a.index - b.index);
    return due.map((each) => each.place);
  }

  /** This function ends the jobs of a list, from the place `from` of the list. */
  #end(due: readonly number[], from: number): void {
    for (let at = from; at < due.length; at += 1) {
      const place = due[at] as number;
      const job = this.#draws.jobs[place] as PlannedJob;
      if (this.#inertFork !== undefined && place === this.#forced) {
        const fork = this.#inertFork;
        this.#inertFork = undefined;
        // A job with no dependent job and no speedup changes nothing after its end, so its inert run is this run.
        if (this.#index.opens(job.key) || this.#edges.some((edge) => edge.place === place)) {
          const run = this.#copy({ inert: place });
          run.go({ part: "ends", ends: due, from: at });
          fork(run);
        }
      }
      const index = this.#places.indexOf(place);
      const end = this.#ends[index] as number;
      const ship = end + (this.#plan.input.review === undefined ? 0 : this.#time(place, "review", end, () => ({ part: "ends", ends: due, from: at })));
      const run = this.#running[index] as RunningJob;
      this.#running = this.#running.toSpliced(index, 1);
      this.#places.splice(index, 1);
      this.#ends.splice(index, 1);
      this.#ended = [...this.#ended, { id: job.id, queue: job.job.queue, start: run.start, end, done: true }];
      this.#ships[place] = ship;
      this.#coming.push(ship);
      if (place !== this.#inert) this.#index.ship(job.key, ship);
    }
  }

  /** This function adds the new jobs of the time of the clock, and sets the count of the workers. */
  #arrive(): void {
    const { incoming } = this.#draws;
    while ((incoming[this.#next]?.at ?? Number.POSITIVE_INFINITY) <= this.#now) this.#index.add([(incoming[this.#next++] as Arrival).job.job]);
    const workers = workersAt(this.#plan.steps, this.#now);
    if (workers === this.#workers) return;
    this.#workers = workers;
    this.#resources = [{ id: SIMULATION_WORKERS, capacity: workers }];
  }

  /** This function starts jobs on the free workers: the forced job first, then the jobs that the policy picks. */
  #pick(): void {
    if (this.#index.waiting === 0) return;
    const { open } = this.#index.at(this.#now);
    const free = this.#running.length < this.#workers;
    if (free && open.length > 0 && this.#worth.size > 0) this.#forkWorth();
    const forced = free && this.#forced !== undefined ? this.#index.openAt(this.#forced) : undefined;
    if (forced !== undefined) {
      const picks = this.#tick([forced], 1);
      // A tick of the policy that does not take the job does not count.
      if (picks.length === 0) this.#ticks -= 1;
      this.#start(picks, 0, true);
    }
    this.#fill();
  }

  /** This function does the tick of the policy on the free workers. */
  #fill(): void {
    this.#start(this.#tick(undefined, this.#workers - this.#running.length), 0, false);
  }

  /** This function makes the run with the forced job for each job of the worth that is open at this time. */
  #forkWorth(): void {
    for (const [place, fork] of this.#worth) {
      if (this.#index.openAt(place) === undefined) continue;
      this.#worth.delete(place);
      fork(this.#copy({ forced: place }));
    }
  }

  /**
   * This function does one tick. It gives the places of the jobs that the policy picks, at most `limit`, and these jobs run then.
   * The policy reads the jobs of `only`, or each open job when the list is absent.
   */
  #tick(only: readonly Job[] | undefined, limit: number): number[] {
    const tick = this.#ticks;
    this.#ticks += 1;
    const picks: number[] = [];
    if (limit <= 0) return picks;
    const { definition, params } = this.#policy;
    const now = this.#now;
    const { tickSeed, jobs, newPlaces } = this.#draws;
    while (picks.length < limit) {
      const ready = only ?? this.#index.at(now).open;
      if (ready.length === 0) break;
      const count = picks.length;
      const view: PolicyView = {
        now,
        tree: this.#plan.tree,
        ready,
        running: this.#running,
        ended: this.#ended,
        resources: this.#resources,
        free: { [SIMULATION_WORKERS]: this.#workers - this.#running.length },
        warm: [],
        // Few policies draw, so the view calculates the seed of the pick at its read.
        get seed() {
          return deriveSeed(deriveSeed(tickSeed, `tick ${tick}`), `pick ${count}`);
        },
        blocked: [],
        needed: [],
      };
      const choice = definition.next(view, params);
      if (choice === null) break;
      const place = this.#plan.placeOf.get(choice.job) ?? newPlaces.get(choice.job) ?? -1;
      if (this.#index.openAt(place) === undefined || (only !== undefined && only[0]?.id !== choice.job)) {
        throw new RangeError(`The policy ${definition.kind} chose the job ${String(choice.job)}, which cannot start now.`);
      }
      this.#index.start(place);
      this.#running = [...this.#running, { job: (jobs[place] as PlannedJob).job, start: now }];
      picks.push(place);
    }
    return picks;
  }

  /** This function starts the work of the picks of a tick, from the place `from` of the list. The jobs are in the list of the running jobs. */
  #start(picks: readonly number[], from: number, forced: boolean): void {
    for (let at = from; at < picks.length; at += 1) {
      const place = picks[at] as number;
      const work = this.#time(place, "work", this.#now, () => ({ part: "starts", picks, from: at, forced }));
      this.#starts[place] = this.#now;
      this.#places.push(place);
      this.#ends.push(this.#now + work);
    }
  }

  /** This function moves the clock to the next event. It gives `false` when no event comes before the horizon. */
  #advance(): boolean {
    const now = this.#now;
    // A pick with a work time of 0 ends at `now`, so the clock stays for one more round.
    let later = Number.POSITIVE_INFINITY;
    for (const end of this.#ends) later = Math.min(later, end);
    if (this.#coming.length > 0) this.#coming = this.#coming.filter((ship) => ship > now);
    for (const ship of this.#coming) later = Math.min(later, ship);
    const arrival = this.#draws.incoming[this.#next];
    if (arrival !== undefined) later = Math.min(later, arrival.at);
    for (const step of this.#plan.steps) if (step.day * SIMULATION_DAY_MS > now) later = Math.min(later, step.day * SIMULATION_DAY_MS);
    if (!Number.isFinite(later) || later >= this.#plan.horizonEnd) return false;
    this.#now = later;
    return true;
  }
}

/**
 * This function does one run of a plan with a seed and a policy, and each run of the ask that shares its first part.
 *
 * - A run with other speedup edges leaves the base run at the first work time or review delay that gets another speedup.
 *   Each fact before that time is the same, because an edge changes only these times.
 * - The first run of a worth leaves the base run at the first time at which its job is open and a worker is free.
 *   The inert run leaves the first run at the end of the work of the job.
 * - A run that does not leave its base gives the outcome object of the base.
 * - Each run has the same result as a run from the time 0. The tests compare it with a run of the general tick.
 */
export function runOnce(plan: RunPlan, seed: number, policy: ResolvedPolicy, ask: RunAsk = {}): RunFamily {
  const draws = new Draws(plan, seed);
  const base = new Run(plan, draws, policy);
  const edges: (RunOutcome | undefined)[] = (ask.edges ?? []).map(() => undefined);
  (ask.edges ?? []).forEach((list, index) => base.branch(list, (run) => (edges[index] = run.outcome())));
  const worth = new Map<number, WorthRuns>();
  for (const place of ask.worthOf ?? []) {
    base.force(place, (run) => {
      let inert: RunOutcome | undefined;
      run.neutral((copy) => (inert = copy.outcome()));
      run.go();
      const first = run.outcome();
      worth.set(place, { first, inert: inert ?? first });
    });
  }
  base.go();
  const outcome = base.outcome();
  return { base: outcome, edges: edges.map((each) => each ?? outcome), worth: (ask.worthOf ?? []).map((place) => worth.get(place) ?? { first: outcome, inert: outcome }) };
}
