/**
 * The simulator of the topology space: a seeded Monte Carlo of each topology on the same items and the same draws.
 * It gives the cost of the items in each unit, the finish of the set, the workers, the peaks and the CI money, with bands.
 * Each result has a record with the canonical hash of its input and of its output.
 */
import { criticalPath } from "@mark1russell7/collections/graph";
import { canonicalHash, deriveSeed, random, seedOf } from "@mark1russell7/rigor-generators";
import { quantileSorted, sorted } from "@mark1russell7/rigor-statistics";
import { sizeProblem, sizeQuantile, type JobSize } from "../size.ts";
import { mergeUps, prCiDollars, sessionConcurrency, type CiRunTerms, type MergeLaw, type PrLoad } from "./coordination.ts";
import { COST_PARTS, NO_COST, addCosts, compactionCycle, costParts, scaleCost, type CostParts, type TokenWeights } from "./episode.ts";
import { checkWeights } from "../context/episode.ts";
import { workerLimits, type LimitName, type LimitTerms } from "./limits.ts";
import { clearCost, continueCost, forkCost, freshCost, keepWarmCall, resumeCost, type ContextTerms } from "./policies.ts";
import { TOPOLOGY_SPACE_NAME, topologyPreset, topologyProblems, type TopologyPoint } from "./space.ts";

/** The name of the format of the record of a topology simulation. */
export const TOPOLOGY_SCHEMA = "scheduler-topology/1";

/** The most runs of one topology simulation. */
export const TOPOLOGY_MAX_RUNS = 10_000;

/** One item of the set. */
export interface TopologyItem {
  readonly id: string;
  /** The key of a size class in `calls`. */
  readonly size: string;
  /** The repository of the item. A session key `repository` groups the items by it. An item with no repository has its own key. */
  readonly repository?: string | undefined;
  /** The initiative of the item. A session key `initiative` groups the items by it. */
  readonly initiative?: string | undefined;
  /** The ids of the items that must finish first. */
  readonly deps?: readonly string[] | undefined;
}

/** The class terms of the items of one size, for worker classes: `C_T4,i·(m_c + e_c·m_next)`. */
export interface ClassTerms {
  /** The meter weight of the class `m_c`. */
  readonly weight: number;
  /** The escalation rate of the class `e_c`, from 0 to 1. */
  readonly escalation: number;
  /** The meter weight of the next class up `m_next`. */
  readonly nextWeight: number;
}

/** The parent sessions of a topology with workers. */
export interface ParentTerms {
  /** The calls of a parent session in an hour. Each call has the mean cost of the cycle of a live session. */
  readonly callsPerHour: number;
  /** The tokens of the result of each item that a parent reads. The parent writes them to its context. The default is 0. */
  readonly resultTokens?: number | undefined;
  /** The output of one keep-warm call of a fork parent. The default is 0. */
  readonly keepWarmOutput?: number | undefined;
  /** The cache life `τ`, in minutes. A fork parent makes one keep-warm call in each cache life. The default is 5. */
  readonly cacheLifeMinutes?: number | undefined;
}

/** The speed terms of a worker. */
export interface SpeedTerms {
  /** The law of the pace of one worker `v`, in items an hour. A number is a pace with no variance. */
  readonly pace: JobSize;
  /** The start time of a new process `t0`, in hours. A topology with a session for each item pays it for each item. The default is 0. */
  readonly startHours?: number | undefined;
  /** The wait of a merge `t_m`, in hours. Each item on a chain of dependencies waits for it. The default is 0. */
  readonly mergeWaitHours?: number | undefined;
  /** The share `q` of the merge wait that a worker does not fill with other work. The default is 0, for a pace that holds the wait. */
  readonly idleShare?: number | undefined;
}

/** The memory and the starts of one headless session, when they are not those of a live session. */
export interface HeadlessTerms {
  readonly memory: number;
  readonly startsPerMinute: number;
}

/** The coordination terms of a simulation. */
export interface CoordinationTerms {
  readonly law: MergeLaw;
  readonly load: PrLoad;
  /** The pull requests of one item `n_PR`. */
  readonly prsPerItem: number;
  readonly runs: CiRunTerms;
}

/** The input of a topology simulation. Each value is JSON. */
export interface TopologyInput {
  readonly items: readonly TopologyItem[];
  /** The law of the calls of an item in a live session, for each size class. A number is a count with no variance. */
  readonly calls: Readonly<Record<string, JobSize>>;
  /** The topologies: the id of a preset, or a point of the space. */
  readonly policies: readonly (string | TopologyPoint)[];
  /** The weights of each unit of cost, by the name of the unit. The engine holds no weight as a constant. */
  readonly units: Readonly<Record<string, TokenWeights>>;
  readonly context: ContextTerms;
  /** The laws of the cold-call ratios. A law takes the place of the ratio of `context.coldCalls`. */
  readonly coldCallLaws?: { readonly fresh?: JobSize | undefined; readonly clear?: JobSize | undefined; readonly fork?: JobSize | undefined } | undefined;
  readonly parents?: ParentTerms | undefined;
  /** The cost of the runner of a headless worker for each item `R_run`, by unit. The default is 0. */
  readonly runner?: Readonly<Record<string, number>> | undefined;
  /** The class terms of each size class, for a topology with worker classes. */
  readonly classes?: Readonly<Record<string, ClassTerms>> | undefined;
  readonly speed: SpeedTerms;
  /** The items that a topology wants in progress. */
  readonly wip: number;
  readonly limits: LimitTerms;
  readonly headless?: HeadlessTerms | undefined;
  readonly coordination?: CoordinationTerms | undefined;
  /** The share `s` of the picks that go to new items, from 0 to below 1. The default is 0, for a fixed set. */
  readonly newShare?: number | undefined;
  /** The count of the runs, from 1 to `TOPOLOGY_MAX_RUNS`. */
  readonly runs: number;
  readonly seed: number;
}

/** The quantiles p10, p50 and p90 of one measure over the runs. It has the form of the band of the entry `/simulate`. */
export interface TopologyBand {
  readonly p10: number;
  readonly p50: number;
  readonly p90: number;
}

/** The smallest probability of a draw. A lognormal law gives a value above 0 at it. */
const SMALLEST_P = 1e-12;

/** The cost of a topology in one unit. */
export interface UnitCost {
  /** The band of the total cost of the set. */
  readonly total: TopologyBand;
  /** The mean of each part of the cost over the runs. */
  readonly parts: CostParts;
}

/** The result of one topology. */
export interface TopologyRow {
  /** The id of the preset, or the text `<space>:<axis values>` of a point. */
  readonly policy: string;
  readonly point: TopologyPoint;
  /** The cost of the set in each unit, by the name of the unit. */
  readonly cost: Readonly<Record<string, UnitCost>>;
  /** The count of the workers, the limit that gives it, and the count of each limit. A limit with no terms or no bound is `null`. */
  readonly workers: { readonly count: number; readonly first: LimitName; readonly limits: Readonly<Record<LimitName, number | null>> };
  /** The band of the hours to finish the set, or `null` when the topology has no worker. */
  readonly finishHours: TopologyBand | null;
  /** The live sessions at the peak, with the sessions that are not workers. */
  readonly sessions: number;
  /** The memory of the sessions at the peak, in MB, or `null` with no memory terms. */
  readonly memory: number | null;
  /** The starts a minute at the peak, or `null` with no start terms. */
  readonly starts: number | null;
  /** `true` when the peaks are in the memory and below the cap of the starts. `null` with no memory and no start terms. */
  readonly fits: boolean | null;
  /** The merge-ups and the CI dollars of the set, or `null` with no coordination terms. */
  readonly coordination: { readonly mergeUps: number; readonly ciDollars: number } | null;
}

/** The record of a topology simulation: the facts that let a reader run it again and check the output. */
export interface TopologyRecord {
  readonly schema: typeof TOPOLOGY_SCHEMA;
  /** The canonical hash (RFC 8785, SHA-256) of the input, from `canonicalHash` of `@mark1russell7/rigor-generators`. */
  readonly input: string;
  /** The canonical hash of the rows of the output. */
  readonly output: string;
  readonly seed: number;
  /** The seed of each run, in order. */
  readonly seeds: readonly number[];
}

/** The result of a topology simulation. */
export interface TopologySimulation {
  /** One row for each topology, in the order of the input. */
  readonly rows: readonly TopologyRow[];
  readonly record: TopologyRecord;
}

/** This function tells if a value is a finite number of 0 or more. */
function amount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** This function gives the point and the name of a topology of the input, or a problem. */
function resolve(policy: string | TopologyPoint): { readonly name: string; readonly point: TopologyPoint } | string {
  if (typeof policy === "string") {
    const preset = topologyPreset(policy);
    return preset === undefined ? `The topology ${policy} is not a preset.` : { name: preset.id, point: preset.point };
  }
  const problems = topologyProblems(policy);
  if (problems.length > 0) return problems.join(" ");
  return { name: `${TOPOLOGY_SPACE_NAME}:${Object.values(policy).map(String).join("/")}`, point: policy };
}

/** This function gives the problems of a law, or `undefined`. */
function lawProblem(law: JobSize | undefined, name: string, positive: boolean): string | undefined {
  if (law === undefined) return undefined;
  const problem = sizeProblem(law);
  if (problem !== undefined) return `The law ${name}: ${problem}.`;
  if (positive && !(sizeQuantile(law, SMALLEST_P) > 0)) return `The law ${name} needs values above 0.`;
  return undefined;
}

/**
 * This function gives the problems of the input of a topology simulation. An empty list tells that the input is good.
 * It examines the items and their dependencies, the laws, the units, the topologies and the numbers of the run.
 */
export function topologyInputProblems(input: TopologyInput): string[] {
  if (typeof input !== "object" || input === null || !Array.isArray(input.items)) return ["The input needs an object with a list of items."];
  const problems: string[] = [];
  const ids = new Set<string>();
  const calls = input.calls ?? {};
  for (const [size, law] of Object.entries(calls)) {
    const problem = lawProblem(law, `of the calls of the size ${size}`, false);
    if (problem !== undefined) problems.push(problem);
  }
  for (const item of input.items) {
    if (typeof item.id !== "string" || item.id === "") problems.push("An item needs an id.");
    else if (ids.has(item.id)) problems.push(`The item ${item.id} is in the list two times.`);
    ids.add(item.id);
    if (!Object.hasOwn(calls, item.size)) problems.push(`The item ${item.id} has the unknown size ${String(item.size)}.`);
  }
  if (problems.length === 0) {
    const chain = criticalPath(input.items.map((item) => ({ id: item.id, duration: 0, after: item.deps ?? [] })));
    if (chain.kind === "missing") problems.push(`The item ${chain.task} depends on the unknown item ${chain.dependency}.`);
    if (chain.kind === "cycle") problems.push(`The items ${chain.cycle.join(", ")} depend on each other in a cycle.`);
  }
  const units = Object.entries(input.units ?? {});
  if (units.length === 0) problems.push("The input needs one unit of cost or more.");
  for (const [name, weights] of units) if (![weights?.read, weights?.write, weights?.output].every(amount)) problems.push(`The weights of the unit ${name} need finite numbers of 0 or more.`);
  if (!Array.isArray(input.policies) || input.policies.length === 0) problems.push("The input needs one topology or more.");
  const points: TopologyPoint[] = [];
  for (const policy of input.policies ?? []) {
    const resolved = resolve(policy);
    if (typeof resolved === "string") problems.push(resolved);
    else points.push(resolved.point);
  }
  if (points.some((each) => each.classes === "worker-classes")) {
    for (const size of new Set(input.items.map((item) => item.size))) {
      const terms = input.classes?.[size];
      if (terms === undefined || ![terms.weight, terms.escalation, terms.nextWeight].every(amount) || terms.escalation > 1) problems.push(`A topology with worker classes needs the class terms of the size ${size}.`);
    }
  }
  if (points.some((each) => each.workerKind === "subagent" || each.contextPolicy === "fork") && input.parents === undefined) problems.push("A topology with subagents or forks needs the terms of the parents.");
  for (const [name, law] of [
    ["fresh", input.coldCallLaws?.fresh],
    ["clear", input.coldCallLaws?.clear],
    ["fork", input.coldCallLaws?.fork],
  ] as const) {
    const problem = lawProblem(law, `of the cold-call ratio ${name}`, true);
    if (problem !== undefined) problems.push(problem);
  }
  const pace = lawProblem(input.speed?.pace, "of the pace", true);
  if (input.speed?.pace === undefined) problems.push("The input needs the law of the pace.");
  else if (pace !== undefined) problems.push(pace);
  for (const value of [input.speed?.startHours, input.speed?.mergeWaitHours, input.speed?.idleShare]) if (value !== undefined && !amount(value)) problems.push("The speed terms need finite numbers of 0 or more.");
  if (!amount(input.wip)) problems.push("The work in progress needs a finite number of 0 or more.");
  if (input.newShare !== undefined && !(amount(input.newShare) && input.newShare < 1)) problems.push("The share of new items needs a number from 0 to below 1.");
  if (!(Number.isInteger(input.runs) && input.runs >= 1 && input.runs <= TOPOLOGY_MAX_RUNS)) problems.push(`The count of the runs is a whole number from 1 to ${String(TOPOLOGY_MAX_RUNS)}.`);
  if (typeof input.seed !== "number" || !Number.isFinite(input.seed)) problems.push("The seed is not a finite number.");
  return problems;
}

/** The draws of one run. Each topology of the run reads the same draws. */
interface Draws {
  readonly calls: ReadonlyMap<string, number>;
  readonly pace: number;
  readonly cold: { readonly fresh?: number; readonly clear?: number; readonly fork?: number };
}

/** This function draws one value of a law with a stream of a run. */
function draw(law: JobSize, seed: number, label: string): number {
  // A draw of 0 gives the quantile 0, and a law of a ratio or a pace has no value 0. So the smallest probability is above 0.
  return sizeQuantile(law, Math.max(SMALLEST_P, random(deriveSeed(seed, label)).next()));
}

/** This function gives the draws of one run. */
function drawsOf(input: TopologyInput, seed: number): Draws {
  const calls = new Map(input.items.map((item) => [item.id, draw(input.calls[item.size] ?? 0, seed, `calls ${item.id}`)]));
  const laws = input.coldCallLaws ?? {};
  const cold: { fresh?: number; clear?: number; fork?: number } = {};
  if (laws.fresh !== undefined) cold.fresh = draw(laws.fresh, seed, "cold fresh");
  if (laws.clear !== undefined) cold.clear = draw(laws.clear, seed, "cold clear");
  if (laws.fork !== undefined) cold.fork = draw(laws.fork, seed, "cold fork");
  return { calls, pace: draw(input.speed.pace, seed, "pace"), cold };
}

/** This function gives the band of a list of values. */
function band(values: readonly number[]): TopologyBand {
  const list = sorted(values);
  return { p10: quantileSorted(list, 0.1), p50: quantileSorted(list, 0.5), p90: quantileSorted(list, 0.9) };
}

/** This function gives the key of an item for a session key. */
function keyOf(item: TopologyItem, point: TopologyPoint): string {
  if (point.sessionKey === "repository") return item.repository === undefined ? `item ${item.id}` : `repository ${item.repository}`;
  if (point.sessionKey === "initiative") return item.initiative === undefined ? `item ${item.id}` : `initiative ${item.initiative}`;
  return "all";
}

/** This function gives the count of the items of each key. */
function keyCounts(items: readonly TopologyItem[], point: TopologyPoint): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(keyOf(item, point), (counts.get(keyOf(item, point)) ?? 0) + 1);
  return counts;
}

/** The fixed facts of one topology: the workers, the sessions, the peaks and the sessions on each repository. */
interface Staffing {
  readonly workers: number;
  readonly first: LimitName;
  readonly limits: Readonly<Record<LimitName, number | null>>;
  /** The sessions that do the items, as a count of working sessions for the speed. */
  readonly speedSessions: number;
  /** The sessions of each key, when one key holds its own sessions, else `null`. */
  readonly perKey: ReadonlyMap<string, number> | null;
  /** The parent sessions. */
  readonly parents: number;
  readonly sessions: number;
  readonly memory: number | null;
  readonly starts: number | null;
  readonly fits: boolean | null;
  /** This function gives the sessions on the repository of an item. */
  readonly onRepository: (repository: string) => number;
}

/** This function gives the staffing of a topology. */
function staffing(input: TopologyInput, point: TopologyPoint): Staffing {
  const headless = point.workerKind === "headless";
  const limits: LimitTerms = headless && input.headless !== undefined
    ? {
        ...input.limits,
        memory: input.limits.memory === undefined ? undefined : { ...input.limits.memory, perSession: input.headless.memory },
        starts: input.limits.starts === undefined ? undefined : { ...input.limits.starts, perSession: input.headless.startsPerMinute },
      }
    : input.limits;
  const found = workerLimits(input.wip, point.wipPerSession, limits);
  const finite = (value: number | null): number | null => (value === null || !Number.isFinite(value) ? null : value);
  const counts = { demand: found.demand, pool: finite(found.pool), ci: finite(found.ci), starts: finite(found.starts), memory: finite(found.memory) };
  const total = input.items.length;
  const byKey = keyCounts(input.items, point);
  const keyed = (point.sessionKey === "repository" || point.sessionKey === "initiative") && point.workerKind === "none";
  let perKey: Map<string, number> | null = null;
  if (keyed) {
    perKey = new Map([...byKey].map(([key, count]) => [key, point.sessionsPerKey === "one" ? 1 : Math.max(1, Math.floor((found.workers * count) / Math.max(1, total)))]));
  }
  const keySessions = perKey === null ? 0 : [...perKey.values()].reduce((sum, count) => sum + count, 0);
  const workerSessions = Math.ceil(found.workers);
  let parents = 0;
  let sessions: number;
  if (keyed) sessions = keySessions;
  else if (point.workerKind === "subagent") {
    // Subagents run in the process of their parent. A parent is a session of an initiative, or each worker session.
    parents = point.sessionKey === "initiative" ? byKey.size : workerSessions;
    sessions = parents;
  } else if (point.contextPolicy === "fork") {
    parents = workerSessions;
    sessions = workerSessions + parents;
  } else sessions = workerSessions;
  const each = (kind: "memory" | "starts"): number | null => {
    const terms = kind === "memory" ? input.limits.memory : input.limits.starts;
    if (terms === undefined) return null;
    const live = terms.perSession;
    const worker = headless && input.headless !== undefined ? (kind === "memory" ? input.headless.memory : input.headless.startsPerMinute) : live;
    // A subagent topology has only parent sessions, and each parent is a live session.
    const workerShare = point.workerKind === "subagent" ? live : worker;
    const base = kind === "starts" && input.limits.starts !== undefined ? input.limits.starts.base : 0;
    return base + input.limits.nonWorkers * live + sessions * workerShare;
  };
  const memory = each("memory");
  const starts = each("starts");
  let fits: boolean | null = null;
  if (memory !== null && input.limits.memory !== undefined) {
    const room = input.limits.memory.live * input.limits.memory.perSession + input.limits.memory.free - input.limits.memory.floor;
    fits = memory <= room;
  }
  if (starts !== null && input.limits.starts !== undefined) fits = (fits ?? true) && starts <= input.limits.starts.cap;
  const repositories = keyCounts(input.items, { ...point, sessionKey: "repository" });
  const working = keyed ? keySessions : found.workers;
  const onRepository = (repository: string): number => {
    if (point.sessionKey === "repository" && perKey !== null) return perKey.get(repository) ?? 1;
    // The sessions spread over the repositories in proportion to the open items of each.
    return (working * (repositories.get(repository) ?? 0)) / Math.max(1, total);
  };
  return { workers: found.workers, first: found.first, limits: counts, speedSessions: working, perKey, parents, sessions: sessions + input.limits.nonWorkers, memory, starts, fits, onRepository };
}

/** This function gives the cost of one item in one unit for the context policy of a topology. */
function itemCost(calls: number, point: TopologyPoint, context: ContextTerms, weights: TokenWeights): CostParts {
  switch (point.contextPolicy) {
    case "continue":
      return continueCost(calls, context, weights);
    case "clear":
      return clearCost(calls, context, weights);
    case "fresh":
      return freshCost(calls, context, weights);
    case "fork":
      return forkCost(calls, context, weights);
    case "resume":
      return resumeCost(calls, compactionCycle(context.live, context.cap, weights).meanContext, context, weights);
  }
}

/** The outcome of one topology in one run. */
interface RunOutcome {
  readonly costs: Readonly<Record<string, CostParts>>;
  readonly finish: number;
  readonly mergeUps: number;
  readonly ciDollars: number;
}

/** This function gives the hours to finish the set in one run. */
function finishHours(input: TopologyInput, point: TopologyPoint, staff: Staffing, pace: number): number {
  const speed = input.speed;
  const start = point.sessionLife === "item" ? (speed.startHours ?? 0) : 0;
  const itemHours = 1 / pace + start + (speed.idleShare ?? 0) * (speed.mergeWaitHours ?? 0);
  const throughput = staff.speedSessions / itemHours;
  if (!(throughput > 0)) return Number.POSITIVE_INFINITY;
  const total = input.items.length;
  const pool = total / (throughput * (1 - (input.newShare ?? 0)));
  const chain = criticalPath(input.items.map((item) => ({ id: item.id, duration: itemHours + (speed.mergeWaitHours ?? 0), after: item.deps ?? [] })));
  const longest = chain.kind === "ok" ? chain.length : 0;
  let keyed = 0;
  if (staff.perKey !== null) {
    for (const [key, count] of keyCounts(input.items, point)) keyed = Math.max(keyed, (count * itemHours) / (staff.perKey.get(key) ?? 1));
  }
  return Math.max(pool, longest, keyed);
}

/** This function gives the outcome of one topology in one run. */
function runTopology(input: TopologyInput, point: TopologyPoint, staff: Staffing, draws: Draws): RunOutcome {
  const finish = finishHours(input, point, staff, draws.pace);
  const context: ContextTerms = { ...input.context, coldCalls: { ...input.context.coldCalls, ...draws.cold } };
  const costs: Record<string, CostParts> = {};
  for (const [unit, weights] of Object.entries(input.units)) {
    checkWeights(weights);
    let sum = NO_COST;
    for (const item of input.items) {
      let cost = itemCost(draws.calls.get(item.id) ?? 0, point, context, weights);
      if (point.classes === "worker-classes") {
        const terms = input.classes?.[item.size];
        cost = scaleCost(cost, (terms?.weight ?? 1) + (terms?.escalation ?? 0) * (terms?.nextWeight ?? 1));
      }
      if (point.workerKind === "headless") cost = addCosts(cost, costParts({ runner: input.runner?.[unit] ?? 0 }));
      sum = addCosts(sum, cost);
    }
    const parents = input.parents;
    if (parents !== undefined && Number.isFinite(finish)) {
      const hours = staff.parents * finish;
      let parent = 0;
      if (point.workerKind === "subagent") {
        parent += hours * parents.callsPerHour * compactionCycle(context.live, context.cap, weights).call.total;
        parent += input.items.length * (parents.resultTokens ?? 0) * weights.write;
      }
      if (point.contextPolicy === "fork") parent += hours * (60 / (parents.cacheLifeMinutes ?? 5)) * keepWarmCall(context.fork.parent, parents.keepWarmOutput ?? 0, weights);
      sum = addCosts(sum, costParts({ parent }));
    }
    costs[unit] = sum;
  }
  let merges = 0;
  let dollars = 0;
  const coordination = input.coordination;
  if (coordination !== undefined) {
    const concurrency = sessionConcurrency(coordination.load);
    for (const item of input.items) {
      // The other sessions on the repository of the item keep `c_s` pull requests open each. With one session on the repository, only `b0` stays.
      const others = Math.max(0, staff.onRepository(item.repository === undefined ? `item ${item.id}` : `repository ${item.repository}`) - 1);
      const each = mergeUps(coordination.law.overlap * others * concurrency, coordination.law);
      merges += coordination.prsPerItem * each;
      dollars += coordination.prsPerItem * prCiDollars(each, coordination.runs);
    }
  }
  return { costs, finish, mergeUps: merges, ciDollars: dollars };
}

/** This function gives the mean of the parts of a list of costs. */
function meanParts(costs: readonly CostParts[]): CostParts {
  const sum = costs.reduce(addCosts, NO_COST);
  return costParts(Object.fromEntries(COST_PARTS.map((key) => [key, sum[key] / Math.max(1, costs.length)])));
}

/**
 * This function runs each topology of the input on the same items and the same draws.
 *
 * - Run `i` gets a seed from the seed of the input and `i`. Each topology of a run reads the same draws: the calls of each item,
 *   the cold-call ratios and the pace.
 * - The cost of an item comes from the episode model of its context policy. A topology with worker classes multiplies it by
 *   `m_c + e_c·m_next`. A headless worker adds the runner. A topology with subagents or forks adds the cost of its parents over the finish.
 * - The workers are the minimum of the limits. The finish of the set is the longest of three times.
 *   These are the work of the pool, the longest chain of dependencies and the work of the busiest key.
 * - The record holds the canonical hash of the input and of the rows. The function is pure: the same input gives the same bytes.
 *
 * @throws RangeError when the input has a problem
 */
export function simulateTopologies(input: TopologyInput): TopologySimulation {
  const problems = topologyInputProblems(input);
  if (problems.length > 0) throw new RangeError(problems.join(" "));
  // Run `i` gets the seed of run `i` of the simulator of the entry `/simulate`, so the two simulators read the same seeds.
  const base = seedOf(input.seed);
  const seeds = Array.from({ length: input.runs }, (_, index) => deriveSeed(base, `run ${index}`));
  const draws = seeds.map((seed) => drawsOf(input, seed));
  const rows: TopologyRow[] = input.policies.map((policy) => {
    const resolved = resolve(policy);
    if (typeof resolved === "string") throw new RangeError(resolved);
    const { name, point } = resolved;
    const staff = staffing(input, point);
    const outcomes = draws.map((each) => runTopology(input, point, staff, each));
    const cost = Object.fromEntries(
      Object.keys(input.units).map((unit) => {
        const list = outcomes.map((outcome) => outcome.costs[unit] ?? NO_COST);
        return [unit, { total: band(list.map((each) => each.total)), parts: meanParts(list) }];
      }),
    );
    const finishes = outcomes.map((outcome) => outcome.finish);
    return {
      policy: name,
      point,
      cost,
      workers: { count: staff.workers, first: staff.first, limits: staff.limits },
      finishHours: finishes.every(Number.isFinite) ? band(finishes) : null,
      sessions: staff.sessions,
      memory: staff.memory,
      starts: staff.starts,
      fits: staff.fits,
      coordination:
        input.coordination === undefined
          ? null
          : { mergeUps: outcomes.reduce((sum, each) => sum + each.mergeUps, 0) / outcomes.length, ciDollars: outcomes.reduce((sum, each) => sum + each.ciDollars, 0) / outcomes.length },
    };
  });
  const record: TopologyRecord = { schema: TOPOLOGY_SCHEMA, input: canonicalHash(input), output: canonicalHash(rows), seed: input.seed, seeds };
  return { rows, record };
}

/** The result of `checkTopologyRecord`. */
export interface TopologyRecordCheck {
  /** `true` when the input has the hash of the record and a new run gives the same output hash. */
  readonly same: boolean;
  readonly problems: readonly string[];
}

/** This function runs the input of a record again and compares the hashes of the input and of the output with the record. */
export function checkTopologyRecord(input: TopologyInput, record: TopologyRecord): TopologyRecordCheck {
  const problems: string[] = [];
  if (record.schema !== TOPOLOGY_SCHEMA) problems.push(`The record has the schema ${String(record.schema)}, not ${TOPOLOGY_SCHEMA}.`);
  if (canonicalHash(input) !== record.input) problems.push("The input does not have the hash of the record.");
  if (problems.length === 0) {
    const again = simulateTopologies(input).record;
    if (again.output !== record.output) problems.push("A new run gives another output hash.");
  }
  return { same: problems.length === 0, problems };
}
