/**
 * The tick of the scheduler: one pure function from a state, a policy and a time to the picks and the next state.
 */
import { deriveSeed } from "@mark1russell7/rigor-generators";
import type { Job, RunningJob, SchedulerState } from "./model.ts";
import { capacityOf, freeOf, groupStartFacts, rootOf, roomOf, startReader, type StartFacts, type StartReader } from "./room.ts";
import { POLICIES } from "./policies.ts";
import { resolvePolicy, type PickLevel, type PolicyChoice, type PolicyRegistry, type PolicySpec, type PolicyView, type ResolvedPolicy } from "./policy.ts";

/** One pick: a job that a tick started. */
export interface JobPick {
  /** The number of the tick, from 0. */
  readonly tick: number;
  /** The time of the tick, in milliseconds. */
  readonly at: number;
  /** The id of the job. */
  readonly job: string;
  /** The id of the queue of the job. */
  readonly queue: string;
  /** The facts of each level of the tree, from the top level to the queue of the job. A policy can give an empty list. */
  readonly levels: readonly PickLevel[];
}

/** The result of a tick or of a replay: the picks in their order, and the state after them. */
export interface TickResult {
  readonly picks: readonly JobPick[];
  readonly state: SchedulerState;
}

/**
 * This function gives the reader of the time at which a complete job ended. A record of the state comes before the end
 * of a job outside the state.
 */
function doneTimes(state: SchedulerState, outside?: ReadonlyMap<string, number>): (id: string) => number | undefined {
  const done = new Map<string, number>();
  for (const record of state.ended) if (record.done) done.set(record.id, record.end);
  return (id) => done.get(id) ?? outside?.get(id);
}

/**
 * This function gives the waiting jobs whose dependencies are complete at `now`, with the later `since` of each.
 *
 * @param outside - The end of each job outside the state, by id. A dependency on such a job is complete at its end.
 */
export function openJobs(state: SchedulerState, now: number, outside?: ReadonlyMap<string, number>): Job[] {
  const done = doneTimes(state, outside);
  const ready: Job[] = [];
  for (const job of state.waiting) {
    let since = job.since;
    let open = false;
    for (const dep of job.deps) {
      const end = done(dep);
      if (end === undefined || end > now) open = true;
      else if (end > since) since = end;
    }
    if (!open) ready.push(since === job.since ? job : { ...job, since });
  }
  return ready;
}

/**
 * This function gives the jobs of a state whose dependencies are complete and whose parent runs, in the order of the state.
 * The `since` of a job with dependencies is the later of its own `since` and the end of its last dependency.
 * A dependency that ends after `now` is not complete at `now`.
 * The function does not examine the needs. `tick` also holds a job whose needs do not fit or break the safe order.
 *
 * @param now - The time of the read. The default is the end of time: each complete record counts.
 */
export function readyJobs(state: SchedulerState, now: number = Number.POSITIVE_INFINITY): Job[] {
  const running = new Set(state.running.map((run) => run.job.id));
  return openJobs(state, now).filter((job) => job.parent === undefined || running.has(job.parent));
}

/** The rules of a tick. A test turns a rule off to show that its gate fails without it. */
export interface TickRules {
  /** With `false`, a job starts when its needs fit, also when no safe order remains. */
  readonly safeOrder: boolean;
  /** With `false`, each job of a group starts alone, as a job with no group. The default is `true`. */
  readonly groups?: boolean | undefined;
}

/** The rules of each tick of the package. */
export const TICK_RULES: TickRules = { safeOrder: true };

/** The options of one tick inside the package, for example a tick of the forward run. */
export interface TickOptions {
  /** The most picks of the tick. The default is no limit. */
  readonly limit?: number | undefined;
  /** The most choices of the policy in the tick. The choice of a group is one choice. The default is no limit. */
  readonly choices?: number | undefined;
  /** The end of each job outside the state, by id. A dependency on such a job is complete at its end. */
  readonly outside?: ReadonlyMap<string, number> | undefined;
  /**
   * The waiting jobs whose dependencies are complete at the time of the tick, as `openJobs` gives them. A caller with an index
   * of these jobs gives the list, and then the tick does not read the dependencies of the whole queue.
   */
  readonly open?: readonly Job[] | undefined;
  /** This function gets each step of the tick that starts jobs. The records of the picks use it. It must not change the step. */
  readonly observe?: ((step: PickStep) => void) | undefined;
}

/** One step of a tick that starts jobs: the choice of the policy, the jobs that start, and the start gate before the step. */
export interface PickStep {
  /** The number of the tick, from 0. */
  readonly tick: number;
  /** The time of the tick, in milliseconds. */
  readonly now: number;
  /** The waiting jobs of the state before the tick, in the order of the state. */
  readonly waiting: readonly Job[];
  /** The start gate before the step. Its list `ready` is the list that the policy got. */
  readonly gate: StartGate;
  /** The choice of the policy. */
  readonly choice: PolicyChoice;
  /** The jobs that start in this step: the chosen job first, then the other jobs of its group. */
  readonly members: readonly Job[];
  /** The rules of the tick. */
  readonly rules: TickRules;
}

/** The result of the start gate at one time. */
export interface StartGate {
  /** The jobs that can start at this time, in the order of the state. */
  readonly ready: readonly Job[];
  /** The jobs whose dependencies are complete and whose parent runs, but that cannot start at this time, in the order of the state. */
  readonly blocked: readonly Job[];
  /** The job that has the reservation, or `null`. */
  readonly reservation: Job | null;
  /** The facts of the start of each job whose dependencies are complete and whose parent runs. */
  readonly facts: ReadonlyMap<string, StartFacts>;
  /** The jobs of the top level that the reservation holds back. */
  readonly held: ReadonlySet<string>;
  /** The waiting jobs that a running job waits for. The reservation does not hold them back. */
  readonly needed: ReadonlySet<string>;
}

/** One job that can start when the room lets it, with the facts of its start. */
interface Candidate {
  readonly job: Job;
  /** With `true`, the job is the top job of its tree. */
  readonly top: boolean;
  /** The facts of the start. The field `root` is right for a job that is not a top job. */
  readonly facts: StartFacts;
  /** With `true`, the needs fit and a safe order remains. The reservation is not in this fact. */
  readonly can: boolean;
}

/**
 * This function gives the waiting jobs of each group, in the order of the state. A job of a group that runs is not in the list.
 * With the rule `groups` off, the result is empty.
 */
function waitingGroups(waiting: readonly Job[], running: ReadonlySet<string>, rules: TickRules): Map<string, Job[]> {
  const groups = new Map<string, Job[]>();
  if (rules.groups === false) return groups;
  for (const job of waiting) if (typeof job.group === "string" && !running.has(job.id)) groups.set(job.group, [...(groups.get(job.group) ?? []), job]);
  return groups;
}

/**
 * This function gives the waiting jobs that a running job waits for. These are the nested jobs of the running trees.
 * Each job that such a job waits for through its dependencies, its parent and its group is in the set too.
 */
function neededJobs(waiting: readonly Job[], running: ReadonlySet<string>, groups: ReadonlyMap<string, readonly Job[]>): Set<string> {
  // Only a nested job is inside a running tree. A queue with no nested job makes no map.
  if (!waiting.some((job) => typeof job.parent === "string")) return new Set();
  const byId = new Map(waiting.map((job) => [job.id, job]));
  const parentOf = (id: string): string | undefined => byId.get(id)?.parent;
  const insideRunning = (job: Job): boolean => {
    const seen = new Set<string>();
    for (let parent = job.parent; typeof parent === "string" && !seen.has(parent); parent = parentOf(parent)) {
      if (running.has(parent)) return true;
      seen.add(parent);
    }
    return false;
  };
  const needed = new Set<string>();
  const stack = waiting.filter(insideRunning).map((job) => job.id);
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (needed.has(id)) continue;
    needed.add(id);
    const job = byId.get(id);
    if (job === undefined) continue;
    for (const dep of job.deps) if (byId.has(dep)) stack.push(dep);
    if (typeof job.parent === "string" && byId.has(job.parent)) stack.push(job.parent);
    if (typeof job.group === "string") for (const member of groups.get(job.group) ?? []) stack.push(member.id);
  }
  return needed;
}

/**
 * This function gives the jobs that can start at one time, and the reservation.
 *
 * - A job starts when each dependency is complete, its parent runs and its draw fits in the free amounts.
 *   A safe order also remains after the start.
 * - The reservation goes to the job of the top level that waited longest past `afterMs` and cannot start. Its claim
 *   is not above the capacity. No other job of the top level takes the room of its claim. A nested job and a job
 *   that a running job waits for are free of the hold, so the hold keeps a safe order.
 * - The waiting jobs of a group are one start. A job of a group is a candidate only when each waiting job of the group
 *   is open and its parent runs. The facts of each job of the group are the facts of the start of the group.
 *   The sum of the claims of the group must not be above the capacity. Each job of the group starts, or no job starts.
 */
export function startGate(state: SchedulerState, open: readonly Job[], running: readonly RunningJob[], now: number, rules: TickRules = TICK_RULES, reader: StartReader = startReader()): StartGate {
  const room = roomOf(capacityOf(state.resources), running.map((run) => run.job));
  const read = reader(room);
  const runningIds = new Set(running.map((run) => run.job.id));
  const groups = waitingGroups(state.waiting, runningIds, rules);
  const parentRuns = (job: Job): boolean => job.parent === undefined || runningIds.has(job.parent);
  const canStart = (facts: StartFacts): boolean => facts.short.length === 0 && (facts.safe || !rules.safeOrder);
  const grouped = (job: Job): boolean => typeof job.group === "string" && (groups.get(job.group)?.length ?? 0) > 1;
  // The candidates of each group, as one start. A group that cannot start yet has no entry, and its jobs are no candidates.
  const units = new Map<string, Candidate[]>();
  const openById = groups.size === 0 ? undefined : new Map(open.map((job) => [job.id, job]));
  for (const [group, members] of groups) {
    if (members.length < 2) continue;
    const opened = members.flatMap((member) => openById?.get(member.id) ?? []);
    if (opened.length !== members.length || !opened.every(parentRuns)) continue;
    const together = groupStartFacts(room, opened);
    const can = canStart(together) && together.over.length === 0;
    units.set(group, opened.map((job) => {
      const root = rootOf(room, job);
      return { job, top: root === job.id, facts: { ...together, root }, can };
    }));
  }
  const needed = neededJobs(state.waiting, runningIds, groups);
  // The common queue has no nested job, no group and no reservation. When all its jobs can start, or none, the list stays as it is.
  if (state.reservation === undefined && groups.size === 0 && open.every((job) => job.parent === undefined)) {
    const can = open.map((job) => canStart(read(job).facts));
    const none = !can.includes(true);
    if (none || !can.includes(false)) {
      const facts = factsOf(() => open.map((job) => ({ job, ...read(job) })));
      return { ready: none ? [] : open, blocked: none ? open : [], reservation: null, get facts() { return facts(); }, held: new Set(), needed };
    }
  }
  const candidates: Candidate[] = [];
  for (const job of open) {
    if (grouped(job)) {
      const item = units.get(job.group as string)?.find((each) => each.job.id === job.id);
      if (item !== undefined) candidates.push(item);
    } else if (parentRuns(job)) {
      const { top, facts } = read(job);
      candidates.push({ job, top, facts, can: canStart(facts) });
    }
  }
  const rule = state.reservation;
  let reserved: Candidate | null = null;
  if (rule !== undefined) {
    for (const item of candidates) {
      if (!item.top || item.can || now - item.job.since < rule.afterMs || item.facts.over.length > 0) continue;
      if (reserved === null || item.job.since < reserved.job.since) reserved = item;
    }
  }
  const held = new Set<string>();
  if (reserved !== null) {
    const { job: first, facts: { claim: hold } } = reserved;
    const own = grouped(first) ? first.group : undefined;
    for (const { job, top, facts } of candidates) {
      if (job.id === first.id || (own !== undefined && job.group === own) || !top || needed.has(job.id)) continue;
      const takes = Object.entries(facts.claim).some(([key, amount]) => amount > 0 && (hold[key] ?? 0) > 0 && freeOf(room, key) - amount < (hold[key] ?? 0));
      if (takes) held.add(job.id);
    }
  }
  const alone = (item: Candidate): boolean => item.can && !held.has(item.job.id);
  // A job of a group starts only when each waiting job of the group can start.
  const ready: Job[] = [];
  const blocked: Job[] = [];
  for (const item of candidates) ((grouped(item.job) ? (units.get(item.job.group as string) ?? []).every(alone) : alone(item)) ? ready : blocked).push(item.job);
  const facts = factsOf(() => candidates);
  return { ready, blocked, reservation: reserved?.job ?? null, get facts() { return facts(); }, held, needed };
}

/**
 * This function gives the read of the facts of the start of each job by id, with the root of each job. The first read makes the map.
 * Only the explain query and the records of the picks read it, so a plain tick makes no map.
 */
function factsOf(items: () => readonly Pick<Candidate, "job" | "top" | "facts">[]): () => ReadonlyMap<string, StartFacts> {
  let map: ReadonlyMap<string, StartFacts> | undefined;
  return () => (map ??= new Map(items().map(({ job, top, facts }) => [job.id, top && facts.root !== job.id ? { ...facts, root: job.id } : facts])));
}

/** This function does one tick with a resolved policy. */
export function tickWith(state: SchedulerState, policy: ResolvedPolicy, now: number, rules: TickRules = TICK_RULES, options: TickOptions = {}): TickResult {
  if (typeof now !== "number" || !Number.isFinite(now)) throw new RangeError("The time of a tick is a finite number.");
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  const originalOf = (id: string): Job | undefined => state.waiting.findLast((job) => job.id === id);
  const reader = startReader();
  let open = options.open ?? openJobs(state, now, options.outside);
  let running: readonly RunningJob[] = state.running;
  const seed = deriveSeed(state.seed, `tick ${state.ticks}`);
  const picks: JobPick[] = [];
  for (let choices = options.choices ?? Number.POSITIVE_INFINITY; choices > 0 && picks.length < limit; choices -= 1) {
    const gate = startGate(state, open, running, now, rules, reader);
    const { ready, blocked, needed } = gate;
    if (ready.length === 0) break;
    const room = roomOf(capacityOf(state.resources), running.map((run) => run.job));
    const view: PolicyView = {
      now,
      tree: state.tree,
      ready,
      running,
      ended: state.ended,
      resources: state.resources,
      free: Object.fromEntries(state.resources.map((resource) => [resource.id, Math.max(0, freeOf(room, resource.id))])),
      warm: state.warm,
      seed: deriveSeed(seed, `pick ${picks.length}`),
      blocked,
      needed: [...needed],
    };
    const choice = policy.definition.next(view, policy.params);
    if (choice === null) break;
    const job = originalOf(choice.job);
    if (job === undefined || !ready.some((item) => item.id === choice.job)) {
      throw new RangeError(`The policy ${policy.definition.kind} chose the job ${String(choice.job)}, which cannot start now.`);
    }
    // The choice of one job of a group starts each ready job of the group: the chosen job first, then the others in the order of the state.
    const group = rules.groups === false ? undefined : job.group;
    const members = group === undefined ? [job] : [job, ...ready.filter((item) => item.group === group && item.id !== job.id).map((item) => originalOf(item.id) ?? item)];
    if (picks.length + members.length > limit) break;
    options.observe?.({ tick: state.ticks, now, waiting: state.waiting, gate, choice, members, rules });
    running = [...running, ...members.map((member) => ({ job: member, start: now }))];
    for (const member of members) picks.push({ tick: state.ticks, at: now, job: member.id, queue: member.queue, levels: choice.levels ?? [] });
    if (picks.length >= limit) break;
    const ids = new Set(members.map((member) => member.id));
    open = open.filter((item) => !ids.has(item.id));
  }
  const started = new Set(picks.map((pick) => pick.job));
  return { picks, state: { ...state, waiting: started.size === 0 ? state.waiting : state.waiting.filter((job) => !started.has(job.id)), running, ticks: state.ticks + 1 } };
}

/**
 * This function does one tick. It asks the policy for one job at a time, and starts each chosen job at `now`.
 * It stops when no job can start or when the policy gives no job.
 *
 * - A job can start when each dependency ended at `now` or before, and its parent runs.
 * - A nested job takes the unused needs of its parent first. The rest, its draw, must fit in the free amounts.
 * - A safe order of the running trees must remain after the start (the rule of the banker). Thus the jobs do not deadlock.
 * - With a reservation rule, a large job that waited too long holds the room of its claim from the other jobs of the top level.
 * - Thus a job does not start when it takes a resource above its capacity.
 * - The waiting jobs of a group start in the same tick, or none of them starts. The policy picks a group by one of its jobs.
 *   Each started job of the group is one pick with the levels of the choice.
 * - The function is pure: it reads no clock, it does no I/O and it does not change its inputs.
 * - The same state, policy and time give the same picks. A policy that draws gets its seed from the state.
 * - The function does not check the state. Check a new state with `stateProblems`.
 *
 * @param state - The state before the tick.
 * @param policy - The policy as data.
 * @param now - The time of the tick, in milliseconds.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @returns The picks in their order, and the state after the tick.
 * @throws RangeError when the policy has a problem, when it chooses a job that cannot start, or when the time is not finite
 */
export function tick(state: SchedulerState, policy: PolicySpec, now: number, registry: PolicyRegistry = POLICIES): TickResult {
  return tickWith(state, resolvePolicy(policy, registry), now);
}
