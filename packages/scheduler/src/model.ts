/**
 * The state of a scheduler as plain data: resources, a tree of queues with shares, and jobs with needs and
 * dependencies. Each value is JSON, so a host can store a state and read it again.
 */
import { stronglyConnectedComponents } from "@mark1russell7/collections/graph";
import { isRecord } from "@mark1russell7/optional/read";
import { shareProblems, type QueueShare } from "./multiqueue/kernel.ts";
import { sizeProblem, type JobSize } from "./size.ts";

/** One resource that the jobs share, for example workers, the tokens of an account or megabytes of memory. */
export interface Resource {
  readonly id: string;
  /** The amount that the running jobs can hold together, 0 or more. Use whole numbers of a small unit. */
  readonly capacity: number;
}

/** One queue of the tree. A queue holds jobs, or it holds child queues. */
export interface Queue extends QueueShare {
  /** The child queues. A queue without this field holds jobs. */
  readonly queues?: readonly Queue[] | undefined;
  /** The child queue that gets each unused share of the children, or `null`. */
  readonly spill?: string | null | undefined;
}

/** The tree of the queues. Each id occurs one time in the whole tree. */
export interface QueueTree {
  /** The queues of the top level. */
  readonly queues: readonly Queue[];
  /** The top queue that gets each unused share, or `null`. */
  readonly spill: string | null;
  /**
   * The id of the queue of the last tier, or no value for no such tier. This queue is not in the list `queues`.
   * A job of it starts only when no other queue gives a pick. It is the queue of the jobs that no queue of the tree takes.
   */
  readonly last?: string | null | undefined;
}

/** One job. */
export interface Job {
  readonly id: string;
  /** The id of a queue that holds jobs. */
  readonly queue: string;
  /** The size of the work: one number or a law. The tick does not read it. A policy or a simulator can read it. */
  readonly size: JobSize;
  /** The amount of each resource that the job holds from its start to its end. A resource that the job does not name has the amount 0. */
  readonly needs: Readonly<Record<string, number>>;
  /** The ids of the jobs that must end first. */
  readonly deps: readonly string[];
  /** The priority of the job. The value 0 comes first. */
  readonly priority: number;
  /** The affinity key of the job, or `null`. A policy can prefer a job with a warm key. */
  readonly affinity: string | null;
  /** The time, in milliseconds, from which the job waits. */
  readonly since: number;
  /**
   * The time, in milliseconds, at which the job is due, or no value for a job with no due time. The tick does not read it.
   * A policy can read it, for example the policy `earliest-deadline`.
   */
  readonly deadline?: number | undefined;
  /**
   * The score of the job for a host with its own rank, or no value for a job with no score. A higher score comes first.
   * The tick does not read it. The policy `score-order` reads it, for example a score of `SCENARIO_SCORES`.
   */
  readonly score?: number | undefined;
  /**
   * The id of the job that this job runs inside, or no value for a job of the top level. A nested job starts only while its
   * parent runs. It takes the unused needs of its parent first, and only the rest comes from the free amounts.
   */
  readonly parent?: string | undefined;
  /**
   * The most of each resource that the job and its nested jobs hold together, from the measured peaks. The default is
   * the needs of the job. The tick starts a job only when a safe order of the running jobs remains with these claims.
   */
  readonly claim?: Readonly<Record<string, number>> | undefined;
  /**
   * The id of the group of the job, or no value for a job alone. The waiting jobs of one group start in the same tick,
   * or none of them starts. The jobs of a group are in one queue. They have one parent, or each job is of the top level.
   */
  readonly group?: string | undefined;
  /**
   * The room above the capacity that this job can use, by resource. The jobs that run inside it can use it too. The default is no such room.
   * A host keeps the reserve out of the capacity, so no other job takes it. A forced start names it here. Two jobs with a reserve share one room.
   */
  readonly reserve?: Readonly<Record<string, number>> | undefined;
  /**
   * The longest time, in milliseconds, for which the job can run on a loan. A job with no value takes no loan.
   * A loan is room that other running jobs hold and do not use: the amounts of `lendable` of the state. A policy gives a loan.
   */
  readonly loanMs?: number | undefined;
}

/** The loan of a running job. The job holds its needs, and a part of them is room that other jobs do not use. */
export interface Loan {
  /** The amounts that the job borrowed at its start. */
  readonly amounts: Readonly<Record<string, number>>;
  /** The time, in milliseconds, at which the tick takes the loan back. */
  readonly until: number;
}

/** One job that runs, with the time of its start. */
export interface RunningJob {
  readonly job: Job;
  /** The time of the start, in milliseconds. */
  readonly start: number;
  /** The loan of the job, or no value for a job that runs in its own room. */
  readonly loan?: Loan | undefined;
}

/** The record of one run that ended. */
export interface EndedJob {
  /** The id of the job. */
  readonly id: string;
  /** The id of the queue of the job. */
  readonly queue: string;
  readonly start: number;
  readonly end: number;
  /** With `true`, the job is complete. With `false`, the run stopped and the job went back to its queue. */
  readonly done: boolean;
}

/** The state of a scheduler. */
export interface SchedulerState {
  readonly resources: readonly Resource[];
  readonly tree: QueueTree;
  /** The jobs that wait. The order of the list decides the last tie of a policy. */
  readonly waiting: readonly Job[];
  /** The jobs that run, in the order of their starts. */
  readonly running: readonly RunningJob[];
  /** The runs that ended, in the order of their ends. */
  readonly ended: readonly EndedJob[];
  /** The affinity keys that are warm. */
  readonly warm: readonly string[];
  /** The seed of the state. A policy that draws gets a seed that comes from this value and from the count of the ticks. */
  readonly seed: number;
  /** The count of the ticks so far. */
  readonly ticks: number;
  /** The rule of the reservation for a large job, or no value for no reservation. */
  readonly reservation?: ReservationRule | undefined;
  /**
   * The amounts that the running jobs hold and do not use, from a measure of the host. The default is no such room.
   * The jobs with a loan are not in the measure. The engine lowers the amounts when a job ends, until the next measure comes.
   */
  readonly lendable?: Readonly<Record<string, number>> | undefined;
}

/**
 * The rule of the reservation for a large job. A job of the top level that waited this long and cannot start gets a
 * reservation. Then no other job of the top level starts in the room of its claim. A nested job and a job that a
 * running job waits for do not wait for the reservation.
 */
export interface ReservationRule {
  /** The wait, in milliseconds, after which a job that cannot start gets the reservation. */
  readonly afterMs: number;
}

/**
 * This function gives a state with no job.
 *
 * @param tree - The tree of the queues.
 * @param resources - The resources and their capacities.
 * @param seed - The seed of the state.
 */
export function emptyState(tree: QueueTree, resources: readonly Resource[], seed: number = 0): SchedulerState {
  return { resources, tree, waiting: [], running: [], ended: [], warm: [], seed, ticks: 0 };
}

/**
 * This function gives the path of each queue that holds jobs: the ids from the top level of the tree to the queue.
 * When an id occurs two times, the first queue keeps the id. The queue of the last tier has no path, because it is not in the tree.
 */
export function queuePaths(tree: QueueTree): Map<string, readonly string[]> {
  const paths = new Map<string, readonly string[]>();
  const seen = new Set<string>();
  const walk = (queues: readonly Queue[], above: readonly string[]): void => {
    for (const queue of queues) {
      if (seen.has(queue.id)) continue;
      seen.add(queue.id);
      const path = [...above, queue.id];
      if (queue.queues === undefined) paths.set(queue.id, path);
      // A list of queues that is not a list is a problem of the tree. Such a queue holds no jobs.
      else if (Array.isArray(queue.queues)) walk(queue.queues, path);
    }
  };
  walk(tree.queues, []);
  return paths;
}

/** This function tells if a value is a finite number of 0 or more. */
function isAmount(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** This function gives the problems of an optional record of amounts. The text `name` starts each problem. */
export function amountProblems(name: string, amounts: unknown, resources: ReadonlySet<string>): string[] {
  if (amounts === undefined) return [];
  if (!isRecord(amounts)) return [`${name} is not a record of amounts.`];
  return Object.entries(amounts).flatMap(([key, amount]) => [
    ...(resources.has(key) ? [] : [`${name} names the unknown resource ${key}.`]),
    ...(isAmount(amount) ? [] : [`${name} has an amount of ${key} that is not a finite number of 0 or more.`]),
  ]);
}

/** This function gives the problems of the loans of the running jobs, and of the room that the jobs can borrow. */
function loanProblems(state: SchedulerState, resources: ReadonlySet<string>): string[] {
  const problems = amountProblems("The room to lend", state.lendable, resources);
  for (const { job, loan } of state.running) {
    if (loan === undefined) continue;
    if (!isRecord(loan)) {
      problems.push(`The job ${job.id} has a loan that is not a record.`);
      continue;
    }
    problems.push(...amountProblems(`The loan of the job ${job.id}`, loan.amounts ?? null, resources));
    if (typeof loan.until !== "number" || !Number.isFinite(loan.until)) problems.push(`The loan of the job ${job.id} has an end that is not a finite number.`);
    const inside = state.running.filter((each) => each.job.parent === job.id).map((each) => each.job.id);
    if (inside.length > 0) problems.push(`The job ${job.id} has a loan, but the jobs ${inside.join(", ")} run inside it.`);
  }
  return problems;
}

/** This function gives the problems of the tree of the queues. */
function treeProblems(tree: QueueTree): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const walk = (queues: readonly Queue[], spill: string | null): void => {
    problems.push(...shareProblems(queues, spill));
    const level = new Set(queues.map((queue) => queue.id));
    for (const id of level) {
      if (seen.has(id)) problems.push(`The queue ${id} is in the tree two times.`);
      seen.add(id);
    }
    for (const queue of queues) {
      if (queue.queues !== undefined && !Array.isArray(queue.queues)) problems.push(`The queue ${queue.id} has a list of queues that is not a list.`);
      else if (queue.queues === undefined) {
        if (queue.spill !== undefined && queue.spill !== null) problems.push(`The queue ${queue.id} holds jobs, so it has no spill queue.`);
      } else if (queue.queues.length === 0) problems.push(`The queue ${queue.id} has an empty list of queues.`);
      else walk(queue.queues, queue.spill ?? null);
    }
  };
  walk(tree.queues, tree.spill);
  const last = tree.last ?? null;
  if (last !== null) {
    if (typeof last !== "string" || last.trim() === "") problems.push("The last tier needs the id of a queue.");
    else if (seen.has(last)) problems.push(`The queue ${last} of the last tier is in the list of queues too.`);
  }
  return problems;
}

/** The facts of a state that the check of one job reads. */
export interface JobContext {
  /** The ids of the queues that hold jobs. */
  readonly leaves: ReadonlySet<string>;
  /** The ids of all queues. */
  readonly queues: ReadonlySet<string>;
  /** The ids of the resources. */
  readonly resources: ReadonlySet<string>;
  /** The ids of the jobs of the state: the jobs that wait, that run and that ended. */
  readonly jobs: ReadonlySet<string>;
  /** The ids of the jobs that wait or run. */
  readonly live: ReadonlySet<string>;
}

/** This function gives the ids of all queues of a tree. */
function queueIds(tree: QueueTree): Set<string> {
  const ids = new Set<string>();
  const walk = (queues: readonly Queue[]): void => {
    for (const queue of queues) {
      ids.add(queue.id);
      if (Array.isArray(queue.queues)) walk(queue.queues);
    }
  };
  walk(tree.queues);
  if (typeof tree.last === "string") ids.add(tree.last);
  return ids;
}

/** This function gives the facts of a state that the check of one job reads. */
export function jobContext(state: SchedulerState): JobContext {
  return {
    leaves: new Set([...queuePaths(state.tree).keys(), ...(typeof state.tree.last === "string" ? [state.tree.last] : [])]),
    queues: queueIds(state.tree),
    resources: new Set(state.resources.map((resource) => resource.id)),
    jobs: new Set([...state.waiting.map((job) => job.id), ...state.running.map((run) => run.job.id), ...state.ended.map((record) => record.id)]),
    live: new Set([...state.waiting.map((job) => job.id), ...state.running.map((run) => run.job.id)]),
  };
}

/**
 * This function gives the problems of one job against the facts of a state. An empty list tells that the job is good.
 * It examines the id, the queue, the size, the needs, the claim, the reserve, the time of a loan, the parent and the group.
 * It also examines the priority, the wait start, the deadline and the names of the dependencies.
 */
export function jobProblems(job: Job, context: JobContext): string[] {
  if (typeof job.id !== "string" || job.id.trim() === "") return ["A job needs an id."];
  const problems: string[] = [];
  if (!context.queues.has(job.queue)) problems.push(`The job ${job.id} is in the unknown queue ${job.queue}.`);
  else if (!context.leaves.has(job.queue)) problems.push(`The job ${job.id} is in the queue ${job.queue}, which holds queues.`);
  const size = sizeProblem(job.size);
  if (size !== undefined) problems.push(`The job ${job.id} has a bad size: ${size}.`);
  if (!isRecord(job.needs)) problems.push(`The job ${job.id} has needs that are not a record of amounts.`);
  for (const [key, amount] of Object.entries(isRecord(job.needs) ? job.needs : {})) {
    if (!context.resources.has(key)) problems.push(`The job ${job.id} needs the unknown resource ${key}.`);
    if (!isAmount(amount)) problems.push(`The job ${job.id} needs an amount of ${key} that is not a finite number of 0 or more.`);
  }
  if (job.claim !== undefined) {
    if (!isRecord(job.claim)) problems.push(`The job ${job.id} has a claim that is not a record of amounts.`);
    const needs: Readonly<Record<string, unknown>> = isRecord(job.needs) ? job.needs : {};
    for (const [key, amount] of Object.entries(isRecord(job.claim) ? job.claim : {})) {
      if (!context.resources.has(key)) problems.push(`The job ${job.id} claims the unknown resource ${key}.`);
      if (!isAmount(amount)) problems.push(`The job ${job.id} claims an amount of ${key} that is not a finite number of 0 or more.`);
      else if (isAmount(needs[key]) && (amount as number) < (needs[key] as number)) problems.push(`The job ${job.id} claims less ${key} than it needs.`);
    }
  }
  problems.push(...amountProblems(`The reserve of the job ${job.id}`, job.reserve, context.resources));
  if (job.loanMs !== undefined && (typeof job.loanMs !== "number" || !Number.isFinite(job.loanMs) || job.loanMs <= 0)) problems.push(`The job ${job.id} has a time of a loan that is not a finite number above 0.`);
  if (job.parent !== undefined) {
    if (typeof job.parent !== "string" || job.parent.trim() === "") problems.push(`The job ${job.id} has a parent that is not an id.`);
    else if (job.parent === job.id) problems.push(`The job ${job.id} runs inside itself.`);
    else if (!context.live.has(job.parent)) problems.push(`The job ${job.id} runs inside the job ${job.parent}, which does not run or wait.`);
  }
  if (job.group !== undefined && (typeof job.group !== "string" || job.group.trim() === "")) problems.push(`The job ${job.id} has a group that is not an id.`);
  if (typeof job.priority !== "number" || !Number.isFinite(job.priority)) problems.push(`The job ${job.id} has a priority that is not a finite number.`);
  if (typeof job.since !== "number" || !Number.isFinite(job.since)) problems.push(`The job ${job.id} has a wait start that is not a finite number.`);
  if (job.deadline !== undefined && (typeof job.deadline !== "number" || !Number.isFinite(job.deadline))) problems.push(`The job ${job.id} has a deadline that is not a finite number.`);
  if (job.score !== undefined && (typeof job.score !== "number" || !Number.isFinite(job.score))) problems.push(`The job ${job.id} has a score that is not a finite number.`);
  if (job.affinity !== null && typeof job.affinity !== "string") problems.push(`The job ${job.id} has an affinity that is not a text or null.`);
  if (!Array.isArray(job.deps)) problems.push(`The job ${job.id} has dependencies that are not a list.`);
  for (const dep of Array.isArray(job.deps) ? job.deps : []) {
    if (dep === job.id) problems.push(`The job ${job.id} depends on itself.`);
    else if (!context.jobs.has(dep)) problems.push(`The job ${job.id} depends on the unknown job ${dep}.`);
  }
  return problems;
}

/**
 * This function gives the problems of a state. An empty list tells that the state is good.
 *
 * It examines the resources, the tree of the queues, each job and the dependencies. A cycle of dependencies is a
 * problem, because its jobs cannot start. A cycle of waits through the parents of nested jobs is a problem too.
 * A need or a claim above the capacity of a resource is not a problem: the capacity can change.
 * A job that runs inside a job with a loan is a problem, because the tick can stop a job with a loan.
 *
 * The rules of the groups:
 *
 * - The jobs of a group are in one queue, because a policy picks a group by one of its jobs.
 * - The jobs of a group have one parent, or each job is of the top level. So each job of the group can start at the same time.
 * - A group whose start waits for the end of one of its own jobs is a problem, because the group cannot start.
 * - A group can have running jobs and waiting jobs, for example after a requeue. The waiting jobs start together.
 */
export function stateProblems(state: SchedulerState): string[] {
  const lists = (["resources", "waiting", "running", "ended", "warm"] as const).filter((key) => !Array.isArray(state[key]));
  if (lists.length > 0) return lists.map((key) => `The state has no list of ${key}.`);
  if (!isRecord(state.tree) || !Array.isArray(state.tree.queues)) return ["The state has no tree of queues."];
  for (const run of state.running) if (!isRecord(run) || !isRecord(run.job)) return ["A running record has no job."];
  const problems: string[] = [];
  const resources = new Set<string>();
  for (const resource of state.resources) {
    if (typeof resource.id !== "string" || resource.id.trim() === "") problems.push("A resource needs an id.");
    else if (resources.has(resource.id)) problems.push(`The resource ${resource.id} is in the list two times.`);
    resources.add(resource.id);
    if (!isAmount(resource.capacity)) problems.push(`The resource ${resource.id} needs a capacity of 0 or more.`);
  }
  problems.push(...treeProblems(state.tree));
  const context = jobContext(state);
  const live = [...state.waiting, ...state.running.map((run) => run.job)];
  const seen = new Set<string>();
  for (const record of state.ended) {
    if (!record.done) continue;
    if (seen.has(record.id)) problems.push(`The job ${record.id} has two complete records.`);
    seen.add(record.id);
  }
  const complete = new Set(seen);
  const liveIds = new Set(live.map((job) => job.id));
  for (const job of live) {
    problems.push(...jobProblems(job, context));
    if (seen.has(job.id)) problems.push(`The job ${job.id} is in the state two times.`);
    seen.add(job.id);
  }
  for (const job of live) {
    for (const dep of Array.isArray(job.deps) ? job.deps : []) {
      // A job that stopped and does not wait again never ends, so a job that depends on it never starts.
      if (dep !== job.id && context.jobs.has(dep) && !complete.has(dep) && !liveIds.has(dep)) {
        problems.push(`The job ${job.id} depends on the job ${dep}, which stopped and does not wait.`);
      }
    }
  }
  const deps = new Map(live.map((job) => [job.id, Array.isArray(job.deps) ? job.deps : []]));
  const depCycles = new Set<string>();
  for (const component of stronglyConnectedComponents(deps.keys(), (id) => deps.get(id) ?? [])) {
    if (component.length > 1) problems.push(`The jobs ${component.join(", ")} depend on each other.`);
    if (component.length > 1) depCycles.add([...component].sort().join(" "));
  }
  problems.push(...groupProblems(live));
  problems.push(...nestingProblems(state, complete, depCycles));
  problems.push(...loanProblems(state, resources));
  for (const run of state.running) {
    if (typeof run.start !== "number" || !Number.isFinite(run.start)) problems.push(`The job ${run.job.id} has a start that is not a finite number.`);
  }
  for (const record of state.ended) {
    if (!Number.isFinite(record.start) || !Number.isFinite(record.end) || record.end < record.start) problems.push(`The ended record of the job ${record.id} has a bad time.`);
  }
  if (state.reservation !== undefined && (!isRecord(state.reservation) || !isAmount(state.reservation.afterMs))) {
    problems.push("The reservation rule needs a wait of 0 or more milliseconds.");
  }
  if (typeof state.seed !== "number" || !Number.isFinite(state.seed)) problems.push("The seed is not a finite number.");
  if (!Number.isInteger(state.ticks) || state.ticks < 0) problems.push("The count of the ticks is not a whole number of 0 or more.");
  return problems;
}

/**
 * This function gives the problems of the waits after one more job waits in a state. The job is new, or it ran and it waits again.
 *
 * - The problems of the queue and the parents of the group of the job.
 * - Each cycle of waits through a group. A job with no group can make such a cycle too, for example a nested job that depends on a job of a group.
 * - The cycle of waits through the parent of the job, for example a nested job that depends on a job that waits for the parent.
 *
 * A state with no waiting group and a job with no parent have no such problem. No job depends on a new job, so a new job with no dependency makes no cycle.
 *
 * @param state - The state without the job.
 * @param job - The job that waits.
 */
export function joinProblems(state: SchedulerState, job: Job): string[] {
  const next: SchedulerState = { ...state, waiting: [...state.waiting, job] };
  const nested = typeof job.parent === "string" && job.deps.length > 0;
  if (!nested && !next.waiting.some((each) => typeof each.group === "string")) return [];
  const members = typeof job.group === "string" ? [...next.waiting, ...next.running.map((run) => run.job)].filter((each) => each.group === job.group) : [];
  const complete = new Set(state.ended.filter((record) => record.done).map((record) => record.id));
  return [...groupProblems(members), ...nestingProblems(next, complete, new Set(), job.id)];
}

/** This function gives the problems of the queues and the parents of the groups of a list of jobs. */
function groupProblems(live: readonly Job[]): string[] {
  const groups = new Map<string, Job[]>();
  for (const job of live) if (typeof job.group === "string" && job.group.trim() !== "") groups.set(job.group, [...(groups.get(job.group) ?? []), job]);
  const problems: string[] = [];
  for (const [group, jobs] of groups) {
    const queues = [...new Set(jobs.map((job) => job.queue))];
    if (queues.length > 1) problems.push(`The group ${group} has jobs in the queues ${queues.join(", ")}. The jobs of a group are in one queue.`);
    const parents = new Set(jobs.map((job) => job.parent ?? null));
    if (parents.size > 1) problems.push(`The group ${group} has jobs with different parents. The jobs of a group have one parent, or each job is of the top level.`);
  }
  return problems;
}

/**
 * This function gives the problems of the nested jobs and of the groups of a state. A problem is a running job whose parent does not run.
 * A loop of parents and a cycle of waits through the parents or the groups are problems too. A cycle of the dependencies alone has its own problem already.
 *
 * The graph has a start and an end for each job that waits or runs. A start waits for the end of each open dependency
 * and for the start of the parent. An end waits for the start of the job and for the end of each nested job.
 *
 * A group with waiting jobs has a start too. The start of each waiting job of the group is the start of the group.
 * The start of the group waits for each open dependency and each parent of its waiting jobs.
 * With the id of a job in `joined`, the function gives only the cycles through a group and the cycles of that job.
 */
function nestingProblems(state: SchedulerState, complete: ReadonlySet<string>, depCycles: ReadonlySet<string>, joined?: string): string[] {
  const problems: string[] = [];
  const running = new Set(state.running.map((run) => run.job.id));
  const live = new Map<string, Job>();
  for (const job of [...state.waiting, ...state.running.map((run) => run.job)]) if (!live.has(job.id)) live.set(job.id, job);
  const children = new Map<string, string[]>();
  for (const job of live.values()) {
    if (typeof job.parent !== "string" || job.parent === job.id || !live.has(job.parent)) continue;
    children.set(job.parent, [...(children.get(job.parent) ?? []), job.id]);
    if (running.has(job.id) && !running.has(job.parent) && joined === undefined) problems.push(`The job ${job.id} runs, but its parent ${job.parent} does not run.`);
  }
  const looped = new Set<string>();
  for (const job of live.values()) {
    if (job.parent === job.id) continue;
    const seen = new Set<string>([job.id]);
    for (let parent = job.parent; typeof parent === "string" && live.has(parent); parent = live.get(parent)?.parent) {
      if (seen.has(parent)) {
        if (!looped.has(parent) && joined === undefined) problems.push(`The parents of the job ${job.id} make a loop.`);
        for (const id of seen) looped.add(id);
        break;
      }
      seen.add(parent);
    }
  }
  const groups = new Map<string, string[]>();
  for (const job of live.values()) if (!running.has(job.id) && typeof job.group === "string") groups.set(job.group, [...(groups.get(job.group) ?? []), job.id]);
  // The waits of the start of one waiting job: the end of each open dependency and the start of the parent.
  const startWaits = (id: string): string[] => {
    const job = live.get(id);
    if (job === undefined) return [];
    const deps = (Array.isArray(job.deps) ? job.deps : []).filter((dep) => dep !== id && live.has(dep) && !complete.has(dep)).map((dep) => `e:${dep}`);
    return typeof job.parent === "string" && live.has(job.parent) ? [...deps, `s:${job.parent}`] : deps;
  };
  const edges = (node: string): string[] => {
    if (node.startsWith("g:")) return (groups.get(node.slice(2)) ?? []).flatMap(startWaits);
    const id = node.slice(2);
    const job = live.get(id);
    if (job === undefined) return [];
    if (node.startsWith("e:")) return [`s:${id}`, ...(children.get(id) ?? []).map((child) => `e:${child}`)];
    if (running.has(id)) return [];
    return typeof job.group === "string" && groups.has(job.group) ? [`g:${job.group}`] : startWaits(id);
  };
  const nodes = [...[...live.keys()].flatMap((id) => [`s:${id}`, `e:${id}`]), ...[...groups.keys()].map((group) => `g:${group}`)];
  for (const component of stronglyConnectedComponents(nodes, edges)) {
    if (component.length < 2 || (joined !== undefined && !component.some((node) => node.startsWith("g:") || node === `s:${joined}`))) continue;
    const ids = [...new Set(component.filter((node) => !node.startsWith("g:")).map((node) => node.slice(2)))].sort();
    if (depCycles.has(ids.join(" ")) || ids.every((id) => looped.has(id))) continue;
    const cycleGroups = component.filter((node) => node.startsWith("g:")).map((node) => node.slice(2)).sort();
    if (cycleGroups.length === 0) problems.push(`The jobs ${ids.join(", ")} wait for each other through their parents.`);
    else problems.push(`${cycleGroups.length === 1 ? "The group" : "The groups"} ${cycleGroups.join(", ")} and ${ids.length === 1 ? "the job" : "the jobs"} ${ids.join(", ")} wait for each other.`);
  }
  return problems;
}
