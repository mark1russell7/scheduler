/**
 * The simulator: a seeded Monte Carlo of a policy over the dependency graph. It gives the value curve with bands.
 * It also gives the velocity, the acceleration, the finish dates of the groups, the critical index and the worth of each job.
 * A record holds the runs. A compare runs the same seeds for each policy.
 */
import { canonicalHash, deriveSeed, seedOf } from "@mark1russell7/rigor-generators";
import { bootstrap, mean, quantileSorted, sorted } from "@mark1russell7/rigor-statistics";
import { POLICIES } from "../policies.ts";
import { resolvePolicy, type PolicyRegistry, type PolicySpec, type ResolvedPolicy } from "../policy.ts";
import { sizeQuantile } from "../size.ts";
import { SIMULATION_DAY_MS, simulationProblems, speedupProblems, type SimulationInput, type Speedup } from "./input.ts";
import { plannedEdges, runOnce, runPlan, type RunFamily, type RunOutcome, type RunPlan } from "./run.ts";

/** The name of the format of the record of a simulation. */
export const SIMULATION_SCHEMA = "scheduler-simulation/1";

/** The count of the bootstrap draws of each interval of a simulation. */
const INTERVAL_RUNS = 2_000;

/** The quantiles p10, p50 and p90 of one measure over the runs. */
export interface Band {
  readonly p10: number;
  readonly p50: number;
  readonly p90: number;
}

/** An interval of a mean over the runs, from a seeded bootstrap of `@mark1russell7/rigor-statistics`. */
export interface MeanInterval {
  /** The mean over the runs. */
  readonly estimate: number;
  readonly low: number;
  readonly high: number;
  /** The level of the interval, 0.95. */
  readonly level: number;
  /** The count of the runs of the mean. */
  readonly n: number;
}

/**
 * The value curve of a simulation on the grid of whole days from 0 to the horizon.
 * `V(t)` is the sum of the values of the jobs that shipped at day `t` or before. Each list has one band for each day.
 */
export interface ValueCurve {
  readonly days: readonly number[];
  readonly value: readonly Band[];
  /** The velocity `(V(t) - V(t - w)) / w` of each run, with the window `w`, or `t` for a day before the window. Day 0 has 0. */
  readonly velocity: readonly Band[];
  /** The acceleration: the same difference of the velocity of each run. */
  readonly acceleration: readonly Band[];
}

/** The finish of one group: the ship time of its last job of the start, in days. */
export interface GroupFinish {
  readonly group: string;
  /** The finish day at p50 and at p80, or `null` when the group does not finish before the horizon in that share of the runs. */
  readonly p50: number | null;
  readonly p80: number | null;
  /** The share of the runs in which the group finishes before the horizon. */
  readonly finished: number;
  /**
   * The share of the finished runs in which each job is on the longest chain to the finish of the group. The chain goes
   * from the last job of the group to its dependency that shipped last, and on to a job with no dependency.
   * A job of another group can be on the chain.
   */
  readonly chain: Readonly<Record<string, number>>;
}

/** The worth of one job: the area between the curve with the job first and the curve without it, over the worth days. */
export interface JobWorth extends MeanInterval {
  readonly job: string;
}

/** The record of one run. */
export interface RunRecord {
  readonly seed: number;
  /** The day at which a worker took each job of the run, or `null` for a job that no worker took before the horizon. */
  readonly starts: Readonly<Record<string, number | null>>;
  /** The ship day of each job of the run, or `null` for a job that does not ship before the horizon. */
  readonly ships: Readonly<Record<string, number | null>>;
  /** The value volume: the area under `V(t)` over the worth days, in value days. */
  readonly volume: number;
}

/**
 * The record of a simulation: the facts that let a reader run it again, and the result of the run. It is plain JSON data.
 * `replaySimulation` runs the input again and checks that the new record is the same.
 */
export interface SimulationRecord {
  readonly schema: typeof SIMULATION_SCHEMA;
  /** The content hash of the input, from `canonicalHash` of `@mark1russell7/rigor-generators`. */
  readonly input: string;
  readonly policy: PolicySpec;
  readonly seed: number;
  /** The seed of each run, in order. */
  readonly seeds: readonly number[];
  readonly horizonDays: number;
  readonly worthDays: number;
  /** The value curve with its bands, its velocity and its acceleration. */
  readonly curve: ValueCurve;
  /** The value volume over the runs. */
  readonly volume: MeanInterval;
  /** The worth of each job of `worthOf`, in the order of the list. */
  readonly worth: readonly JobWorth[];
}

/** The result of a simulation. */
export interface Simulation {
  readonly curve: ValueCurve;
  /** The value volume: the mean area under `V(t)` over the worth days, in value days. */
  readonly volume: MeanInterval;
  /** The finish of each group of the jobs of the start, in the order of the first job of each group. */
  readonly groups: readonly GroupFinish[];
  /**
   * The critical index of each job of the start. It is the share of the finished runs of its group with the job on the
   * longest chain to the finish. A job with no group has the chain to the last ship of all jobs of the start.
   */
  readonly critical: Readonly<Record<string, number>>;
  /** The worth of each job of `worthOf`, in the order of the list. */
  readonly worth: readonly JobWorth[];
  readonly record: SimulationRecord;
  /** The record of each run, with the option `keepRuns`. */
  readonly runs?: readonly RunRecord[] | undefined;
}

/** This function gives the seed of each run of an input. */
export function simulationSeeds(input: Pick<SimulationInput, "seed" | "runs">): number[] {
  const base = seedOf(input.seed);
  return Array.from({ length: input.runs }, (_, index) => deriveSeed(base, `run ${index}`));
}

/** This function gives the band of a list of values. */
function band(values: readonly number[]): Band {
  const list = sorted(values);
  return { p10: quantileSorted(list, 0.1), p50: quantileSorted(list, 0.5), p90: quantileSorted(list, 0.9) };
}

/** This function gives the bootstrap interval of the mean of values, with a seed from a label. */
function meanInterval(values: readonly number[], seed: number, label: string): MeanInterval {
  const { estimate, low, high, level } = bootstrap(values, mean, { runs: INTERVAL_RUNS, seed: deriveSeed(seed, label) });
  return { estimate, low, high, level, n: values.length };
}

/** This function gives the day of each job of a run in a list of times. A job with no time gets `null`. */
function daysOf(outcome: RunOutcome, times: readonly (number | undefined)[]): Record<string, number | null> {
  return Object.fromEntries(
    outcome.jobs.map((job, place): [string, number | null] => {
      const at = times[place];
      return [job.id, at === undefined ? null : at / SIMULATION_DAY_MS];
    }),
  );
}

/** This function gives the value curve of one run on the grid of whole days. */
function runCurve(outcome: RunOutcome, days: number): number[] {
  const steps = new Array<number>(days + 1).fill(0);
  outcome.jobs.forEach((job, place) => {
    const ship = outcome.ships[place];
    if (ship === undefined) return;
    const day = Math.ceil(ship / SIMULATION_DAY_MS);
    if (day <= days) steps[day] = (steps[day] ?? 0) + job.value;
  });
  let total = 0;
  return steps.map((step) => (total += step));
}

/**
 * This function gives the area under the value curve of a run from 0 to `worthDays`, in value days.
 * The job at the place `inert` gives no value.
 */
function runVolume(outcome: RunOutcome, worthDays: number, inert?: number): number {
  let area = 0;
  outcome.jobs.forEach((job, place) => {
    const ship = outcome.ships[place];
    if (ship === undefined) return;
    const day = ship / SIMULATION_DAY_MS;
    if (day < worthDays) area += (place === inert ? 0 : job.value) * (worthDays - day);
  });
  return area;
}

/** This function gives the windowed difference of a series: `(s(t) - s(t - k)) / k`, with `k` the window or `t`. */
function slope(series: readonly number[], window: number): number[] {
  return series.map((value, day) => {
    const k = Math.min(day, window);
    return k === 0 ? 0 : (value - (series[day - k] ?? 0)) / k;
  });
}

/** This function gives the band of each day of a list of series of one length. */
function bands(series: readonly (readonly number[])[]): Band[] {
  const length = series[0]?.length ?? 0;
  return Array.from({ length }, (_, day) => band(series.map((each) => each[day] ?? 0)));
}

/** This function gives the finish day and the place of the last job of a set of jobs in a run. It gives `null` when a job does not ship. */
function finishOf(outcome: RunOutcome, places: readonly number[]): { readonly day: number; readonly last: number } | null {
  const idOf = (place: number): string => outcome.jobs[place]?.id ?? "";
  let last: number | null = null;
  let end = Number.NEGATIVE_INFINITY;
  for (const place of places) {
    const ship = outcome.ships[place];
    if (ship === undefined) return null;
    if (ship > end || (ship === end && last !== null && idOf(place) < idOf(last))) {
      end = ship;
      last = place;
    }
  }
  return last === null ? null : { day: end / SIMULATION_DAY_MS, last };
}

/** This function gives the places of the jobs of the longest chain to a job: each time the dependency that shipped last. */
function chainTo(outcome: RunOutcome, last: number): number[] {
  const idOf = (place: number): string => outcome.jobs[place]?.id ?? "";
  const chain: number[] = [];
  for (let place: number | undefined = last; place !== undefined; ) {
    chain.push(place);
    let next: number | undefined;
    let end = Number.NEGATIVE_INFINITY;
    for (const dep of outcome.jobs[place]?.deps ?? []) {
      const ship = outcome.ships[dep] ?? Number.NEGATIVE_INFINITY;
      if (ship > end || (ship === end && next !== undefined && idOf(dep) < idOf(next))) {
        end = ship;
        next = dep;
      }
    }
    place = next;
  }
  return chain;
}

/** This function gives a quantile of finish days, with `null` for the days of the runs that do not finish. */
function finishQuantile(days: readonly number[], p: number): number | null {
  const list = sorted(days);
  const value = quantileSorted(list, p, "nearest-rank");
  return Number.isFinite(value) ? value : null;
}

/** The finish facts of one set of jobs over the runs. */
interface FinishFacts {
  readonly days: number[];
  /** The count of the runs with each job on the chain, by the place of the job. */
  readonly chain: Map<number, number>;
  finished: number;
}

/** This function gives the finish of each group and the critical index of each job of the start. */
function finishes(plan: RunPlan, outcomes: readonly RunOutcome[]): { readonly groups: GroupFinish[]; readonly critical: Record<string, number> } {
  const sets = new Map<string | null, number[]>();
  plan.jobs.forEach((job, place) => {
    const key = job.group ?? null;
    const set = sets.get(key);
    if (set === undefined) sets.set(key, [place]);
    else set.push(place);
  });
  const all = plan.jobs.map((_, place) => place);
  const facts = new Map<string | null, FinishFacts>();
  for (const key of sets.keys()) facts.set(key, { days: [], chain: new Map(), finished: 0 });
  for (const outcome of outcomes) {
    for (const [key, places] of sets) {
      const fact = facts.get(key) as FinishFacts;
      const finish = finishOf(outcome, key === null ? all : places);
      fact.days.push(finish?.day ?? Number.POSITIVE_INFINITY);
      if (finish === null) continue;
      fact.finished++;
      for (const place of chainTo(outcome, finish.last)) fact.chain.set(place, (fact.chain.get(place) ?? 0) + 1);
    }
  }
  const share = (fact: FinishFacts, place: number): number => (fact.finished === 0 ? 0 : (fact.chain.get(place) ?? 0) / fact.finished);
  const critical: Record<string, number> = {};
  plan.jobs.forEach((job, place) => (critical[job.id] = share(facts.get(job.group ?? null) as FinishFacts, place)));
  const groups = [...facts].flatMap(([key, fact]): GroupFinish[] => {
    if (key === null) return [];
    const chain = Object.fromEntries([...fact.chain.keys()].map((place): [string, number] => [plan.jobs[place]?.id ?? "", share(fact, place)]).sort(([a], [b]) => (a < b ? -1 : 1)));
    return [{ group: key, p50: finishQuantile(fact.days, 0.5), p80: finishQuantile(fact.days, 0.8), finished: fact.finished / outcomes.length, chain }];
  });
  return { groups, critical };
}

/** This function checks an input, and gives its plan, its policy, its seeds and its days. */
function prepare(input: SimulationInput, registry: PolicyRegistry): { readonly plan: RunPlan; readonly policy: ResolvedPolicy; readonly seeds: number[]; readonly worthDays: number } {
  const problems = simulationProblems(input, registry);
  if (problems.length > 0) throw new RangeError(problems.join(" "));
  return { plan: runPlan(input), policy: resolvePolicy(input.policy, registry), seeds: simulationSeeds(input), worthDays: Math.min(input.worthDays ?? 30, input.horizonDays) };
}

/** The runs of a simulation over its seeds, and the facts that the result reads. */
interface Runs {
  readonly plan: RunPlan;
  readonly seeds: readonly number[];
  readonly worthDays: number;
  readonly outcomes: readonly RunOutcome[];
  /** The value volume of each run. */
  readonly volumes: readonly number[];
  /** The worth of each job of `worthOf`, in the order of the list. */
  readonly worth: readonly JobWorth[];
}

/**
 * This function does the runs of an input. The runs of one seed share their first part: the base run, the runs of the worth and the runs of the changed edges.
 *
 * The worth of a job is the difference of the value volumes of two runs. The job is first in the two runs, and it is inert in the second run.
 * An inert job still takes its work time, but it gives no value, it opens no dependent job and it starts no speedup.
 * Thus the worth is the gain of the job, and its cost stays in its size.
 *
 * @param each - This function gets the runs of each seed. Only the base runs stay in memory after it.
 */
function runAll(input: SimulationInput, registry: PolicyRegistry, changes: readonly (readonly Speedup[])[] = [], each?: (family: RunFamily, worthDays: number) => void): Runs {
  const { plan, policy, seeds, worthDays } = prepare(input, registry);
  const worthOf = (input.worthOf ?? plan.jobs.map((job) => job.id)).map((id) => plan.placeOf.get(id) as number);
  const edges = changes.map((speedups) => plannedEdges(plan.placeOf, speedups));
  const gains = worthOf.map((): number[] => []);
  const outcomes: RunOutcome[] = [];
  for (const seed of seeds) {
    const family = runOnce(plan, seed, policy, { edges, worthOf });
    outcomes.push(family.base);
    family.worth.forEach(({ first, inert }, index) => gains[index]?.push(runVolume(first, worthDays) - runVolume(inert, worthDays, worthOf[index])));
    each?.(family, worthDays);
  }
  const base = seedOf(input.seed);
  const worth = worthOf.map((place, index): JobWorth => {
    const job = plan.jobs[place]?.id ?? "";
    return { job, ...meanInterval(gains[index] ?? [], base, `worth ${job}`) };
  });
  return { plan, seeds, worthDays, outcomes, volumes: outcomes.map((outcome) => runVolume(outcome, worthDays)), worth };
}

/**
 * This function runs a seeded Monte Carlo of a policy over the dependency graph of the jobs.
 *
 * - Each run draws the work time of each job from its size law, and its review delay and fix rounds from the review stage.
 *   The draws of a job come from the seed of the run and the id of the job. Thus each policy and each change of one job gets paired draws.
 * - A free worker takes the job that the policy picks from the ready jobs. A job is ready when each dependency shipped.
 * - A speedup edge divides each later work time of its target by its factor, from the ship time of its job.
 * - The result has the value curve with p10, p50 and p90 bands, its velocity, its acceleration and the value volume.
 * - The result also has the finish of each group at p50 and p80, the critical index and the worth of each job.
 * - A record holds the content hash of the input and the seed of each run.
 * - The function is pure: the same input gives the same result.
 *
 * @param input - The input. Check it first with `simulationProblems`.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @throws RangeError when the input has a problem
 */
export function simulate(input: SimulationInput, registry: PolicyRegistry = POLICIES): Simulation {
  return resultOf(input, runAll(input, registry));
}

/** This function gives the result of a simulation from its runs. */
function resultOf(input: SimulationInput, { plan, seeds, worthDays, outcomes, volumes, worth }: Runs): Simulation {
  const base = seedOf(input.seed);
  const days = Math.floor(input.horizonDays);
  const window = input.window ?? 7;
  const curves = outcomes.map((outcome) => runCurve(outcome, days));
  const velocities = curves.map((curve) => slope(curve, window));
  const { groups, critical } = finishes(plan, outcomes);
  const curve: ValueCurve = { days: Array.from({ length: days + 1 }, (_, day) => day), value: bands(curves), velocity: bands(velocities), acceleration: bands(velocities.map((series) => slope(series, window))) };
  const volume = meanInterval(volumes, base, "volume");
  const record: SimulationRecord = { schema: SIMULATION_SCHEMA, input: canonicalHash(input), policy: input.policy, seed: input.seed, seeds, horizonDays: input.horizonDays, worthDays, curve, volume, worth };
  const runs = input.keepRuns === true
    ? outcomes.map((outcome, index): RunRecord => ({
        seed: seeds[index] as number,
        starts: daysOf(outcome, outcome.starts),
        ships: daysOf(outcome, outcome.ships),
        volume: volumes[index] as number,
      }))
    : undefined;
  return {
    curve,
    volume,
    groups,
    critical,
    worth,
    record,
    ...(runs === undefined ? {} : { runs }),
  };
}

/** The result of `replaySimulation`. */
export interface Replay {
  /** `true` when the input has the hash of the record and a new run gives the same record. */
  readonly same: boolean;
  /** The new record. It is absent when the input does not have the hash of the record, because then no run is done. */
  readonly record?: SimulationRecord | undefined;
  /** The names of the fields of the record that differ, or the reason that no run was done. Empty when `same` is `true`. */
  readonly problems: readonly string[];
}

/**
 * This function runs the input of a stored record again, and checks that the new record is the same as the stored one.
 * The check is by the content hash of each field, so a record that went through JSON text gives the same answer.
 *
 * - The input must have the content hash of the record. When it does not, no run is done and `same` is `false`.
 * - The same input and the same seed give the same record, because the simulation is pure.
 *
 * @param record - The stored record, for example from the field `record` of a simulation.
 * @param input - The input of the run. Check it first with `simulationProblems`.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @throws RangeError when the input has a problem
 */
export function replaySimulation(record: SimulationRecord, input: SimulationInput, registry: PolicyRegistry = POLICIES): Replay {
  if (record.schema !== SIMULATION_SCHEMA) return { same: false, problems: [`The schema ${String(record.schema)} is not ${SIMULATION_SCHEMA}.`] };
  if (canonicalHash(input) !== record.input) return { same: false, problems: ["The input does not have the hash of the record."] };
  const fresh = simulate(input, registry).record;
  const fields = new Set<string>([...Object.keys(record), ...Object.keys(fresh)]);
  const differs = (field: string): boolean => canonicalHash(Object.hasOwn(record, field) ? (record as unknown as Record<string, unknown>)[field] : null) !== canonicalHash(Object.hasOwn(fresh, field) ? (fresh as unknown as Record<string, unknown>)[field] : null);
  const problems = [...fields].filter(differs).sort();
  return { same: problems.length === 0, record: fresh, problems };
}

/** One policy of a compare, with its label. */
export interface ComparedPolicy {
  readonly label: string;
  readonly policy: PolicySpec;
}

/** One row of a compare. */
export interface ComparisonRow {
  readonly label: string;
  readonly simulation: Simulation;
  /**
   * The paired difference of the value volume from the first row. For each seed, it is the volume of this policy less
   * the volume of the first policy. The first row has the difference 0.
   */
  readonly difference: MeanInterval;
}

/**
 * This function runs one simulation for each policy on the same seeds, and gives the paired difference of each value
 * volume from the first policy. Without the field `worthOf` in the input, no row gets a worth, because each worth costs two runs for each seed.
 *
 * @param input - The input. Its policy is not used.
 * @param policies - The policies, with a label for each. The first one is the base.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @throws RangeError when the input or a policy has a problem, or when the list of the policies is empty
 */
export function compareSimulations(input: SimulationInput, policies: readonly ComparedPolicy[], registry: PolicyRegistry = POLICIES): ComparisonRow[] {
  if (policies.length === 0) throw new RangeError("A compare needs one policy or more.");
  const labels = new Set<string>();
  for (const each of policies) {
    if (labels.has(each.label)) throw new RangeError(`The label ${each.label} is in the list two times.`);
    labels.add(each.label);
  }
  const worthOfJobs = input.worthOf ?? [];
  const simulations = policies.map((each) => simulate({ ...input, policy: each.policy, worthOf: worthOfJobs, keepRuns: true }, registry));
  const baseVolumes = (simulations[0]?.runs ?? []).map((run) => run.volume);
  const base = seedOf(input.seed);
  return simulations.map((simulation, index): ComparisonRow => {
    const label = (policies[index] as ComparedPolicy).label;
    const differences = (simulation.runs ?? []).map((run, at) => run.volume - (baseVolumes[at] ?? 0));
    const { curve, volume, groups, critical, worth, record } = simulation;
    const view: Simulation = input.keepRuns === true ? simulation : { curve, volume, groups, critical, worth, record };
    return { label, simulation: view, difference: meanInterval(differences, base, `difference ${label}`) };
  });
}

/** One changed list of speedup edges, with its label. */
export interface SpeedupVariant {
  readonly label: string;
  /** The speedup edges of the variant, in place of the edges of the input. */
  readonly speedups: readonly Speedup[];
}

/** One row of `simulateSpeedups`: the result of the input with the edges of one variant. */
export interface SpeedupRow {
  readonly label: string;
  /** The value volume over the runs. It is the field `volume` of `simulate` for the input with the edges of the variant. */
  readonly volume: MeanInterval;
  /** The paired difference of the value volume from the base. For each seed, it is the volume of the variant less the volume of the base. */
  readonly difference: MeanInterval;
  /** The count of the runs in which the changed edges change nothing. The base run is the result of such a run. */
  readonly equalRuns: number;
}

/** The result of `simulateSpeedups`. */
export interface SpeedupComparison {
  /** The simulation of the input with its own edges. */
  readonly base: Simulation;
  /** One row for each variant, in the order of the list. */
  readonly rows: readonly SpeedupRow[];
}

/**
 * This function simulates an input, and the same input with each of a list of changed speedup edges. The result of a variant is the result
 * of a simulation of its own, but the variants share the work of the base run.
 *
 * - An edge changes only the work times and the review delays after the ship of its job. Thus each run of a variant takes the state of the
 *   base run until the first of these times that gets another speedup. It calculates only the rest.
 * - A run in which no such time differs is the base run, and it costs nothing more.
 * - Without the field `worthOf` in the input, no job of the base gets a worth.
 *
 * To know the volume that the edges of a job give, use a variant without these edges.
 *
 * @param input - The input. Its field `speedups` has the edges of the base.
 * @param variants - The changed edges, with a label for each.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @throws RangeError when the input or a variant has a problem, or when two variants have the same label
 */
export function simulateSpeedups(input: SimulationInput, variants: readonly SpeedupVariant[], registry: PolicyRegistry = POLICIES): SpeedupComparison {
  const labels = new Set<string>();
  for (const { label, speedups } of variants) {
    if (labels.has(label)) throw new RangeError(`The label ${label} is in the list two times.`);
    labels.add(label);
    const problems = speedupProblems({ ...input, speedups });
    if (problems.length > 0) throw new RangeError(`The variant ${label} has a problem. ${problems.join(" ")}`);
  }
  const given: SimulationInput = { ...input, worthOf: input.worthOf ?? [] };
  const volumes = variants.map((): number[] => []);
  const equal = variants.map(() => 0);
  const runs = runAll(given, registry, variants.map((variant) => variant.speedups), (family, worthDays) => {
    family.edges.forEach((outcome, index) => {
      volumes[index]?.push(runVolume(outcome, worthDays));
      if (outcome === family.base) equal[index] = (equal[index] ?? 0) + 1;
    });
  });
  const base = seedOf(input.seed);
  const rows = variants.map(({ label }, index): SpeedupRow => {
    const own = volumes[index] ?? [];
    const differences = own.map((volume, at) => volume - (runs.volumes[at] ?? 0));
    return { label, volume: meanInterval(own, base, "volume"), difference: meanInterval(differences, base, `difference ${label}`), equalRuns: equal[index] ?? 0 };
  });
  return { base: resultOf(given, runs), rows };
}

/**
 * This function gives an input with the priority of each job from a score. The job with the highest score gets the
 * priority 0, and the next one gets 1. A tie goes to the earlier job of the list. A job with no score comes last.
 * With the policy `strict-priority`, the input then runs the rank of the score.
 *
 * @param input - The input.
 * @param scores - The score of each job, by id.
 */
export function withPriorities(input: SimulationInput, scores: Readonly<Record<string, number>>): SimulationInput {
  const order = input.jobs
    .map((job, index) => ({ id: job.id, index, score: Object.hasOwn(scores, job.id) ? (scores[job.id] as number) : Number.NEGATIVE_INFINITY }))
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const rank = new Map(order.map((each, place) => [each.id, place]));
  return { ...input, jobs: input.jobs.map((job) => ({ ...job, priority: rank.get(job.id) ?? input.jobs.length })) };
}

/** This function gives the median work time of a job, in days. */
function medianDays(input: SimulationInput, size: string | number): number {
  if (typeof size === "number") return size;
  const law = input.sizes?.[size];
  return law === undefined ? Number.NaN : sizeQuantile({ family: "lognormal", mu: Math.log(law.median), sigma: law.spread }, 0.5);
}

/**
 * This function gives the cost of delay over the size of each job: its value for each day over the median of its work
 * time. The time is in days. A job with a median of 0 gets the score of an infinite number when its value is above 0, and 0 when not.
 * The result is the score `value-per-size` of `SCENARIO_SCORES`. It reads no priority and no dependent job.
 */
export function costOfDelayScores(input: SimulationInput): Record<string, number> {
  return Object.fromEntries(input.jobs.map((job) => {
    const value = job.value ?? 0;
    const days = medianDays(input, job.size);
    return [job.id, days > 0 ? value / days : value > 0 ? Number.POSITIVE_INFINITY : 0];
  }));
}

/** This function is the second name of `costOfDelayScores`. The name tells the formula: the value for each day over the median work time. */
export const valuePerSizeScores: typeof costOfDelayScores = costOfDelayScores;

/**
 * This function gives the worth of each job over the median of its work time, in days. Thus it gives the rank by the worth for each unit of work.
 * It is the score `worth-per-size` of `SCENARIO_SCORES`. The worth is the estimate of the simulation, not the worth of the entry `/worth`.
 */
export function worthScores(input: SimulationInput, simulation: Pick<Simulation, "worth">): Record<string, number> {
  const sizes = new Map(input.jobs.map((job) => [job.id, medianDays(input, job.size)]));
  return Object.fromEntries(simulation.worth.map((each) => {
    const days = sizes.get(each.job) ?? Number.NaN;
    return [each.job, days > 0 ? each.estimate / days : each.estimate > 0 ? Number.POSITIVE_INFINITY : each.estimate < 0 ? Number.NEGATIVE_INFINITY : 0];
  }));
}
