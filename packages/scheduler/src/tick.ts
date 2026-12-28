/**
 * The tick of the scheduler: one pure function from a state, a policy and a time to the picks and the next state.
 */
import { deriveSeed } from "@mark1russell7/rigor-generators";
import { lendableAfterStart, takeLoansBack, type LoanEnd } from "./loan.ts";
import type { Job, RunningJob, SchedulerState } from "./model.ts";
import { capacityOf, extrasOf, freeOf, groupStartFacts, NO_EXTRAS, rootOf, roomOf, startReader, type Amounts, type Extras, type Room, type StartFacts, type StartReader } from "./room.ts";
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
  /** The amounts that the job borrowed, or no value for a start with no loan. The loan ends after the `loanMs` of the job. */
  readonly loan?: Readonly<Record<string, number>> | undefined;
}

/** The result of a tick or of a replay: the picks in their order, and the state after them. */
export interface TickResult {
  readonly picks: readonly JobPick[];
  readonly state: SchedulerState;
  /** The loans that the ticks took back, in their order. A result with no such loan does not have the list. */
  readonly loanEnds?: readonly LoanEnd[] | undefined;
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

/** The set of a gate with no job inside a loan. */
const NO_IDS: ReadonlySet<string> = new Set();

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
  /** The room of the running jobs. */
  readonly room: Room;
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
  /** The jobs of `blocked` that can start with a loan, in the order of the state. */
  readonly loans: readonly Job[];
  /** The jobs whose parent runs on a loan. Such a job waits until the loan of its parent ends. */
  readonly inLoan: ReadonlySet<string>;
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
 * - A job with a `loanMs` that is short of room can start with a loan. Its draw must fit in the free amounts with the room to lend.
 *   Each other rule stays: its claim is not above the capacity, a safe order remains and no reservation holds it. A job of a group gets no loan.
 * - A nested job does not start inside a job with a loan, because the tick can stop that job.
 *
 * The `extras` are the running jobs with a loan or a reserve, as `extrasOf` gives them. A tick reads them one time.
 */
export function startGate(state: SchedulerState, open: readonly Job[], running: readonly RunningJob[], now: number, rules: TickRules = TICK_RULES, reader: StartReader = startReader(), extras: Extras = extrasOf(running)): StartGate {
  const { borrowers } = extras;
  const room = roomOf(capacityOf(state.resources), running.map((run) => run.job), extras);
  const read = reader(room);
  const runningIds = new Set(running.map((run) => run.job.id));
  const groups = waitingGroups(state.waiting, runningIds, rules);
  const parentRuns = (job: Job): boolean => job.parent === undefined || runningIds.has(job.parent);
  const lendable = state.lendable;
  const inLoan = borrowers.size === 0 ? NO_IDS : new Set(open.flatMap((job) => (job.parent !== undefined && borrowers.has(job.parent) ? [job.id] : [])));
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
    const can = canStart(together) && together.over.length === 0 && !opened.some((job) => inLoan.has(job.id));
    units.set(group, opened.map((job) => {
      const root = rootOf(room, job);
      return { job, top: root === job.id, facts: { ...together, root }, can };
    }));
  }
  const needed = neededJobs(state.waiting, runningIds, groups);
  const lends = lendable !== undefined && open.some((job) => job.loanMs !== undefined);
  // The common queue has no nested job, no group, no reservation and no loan. When all its jobs can start, or none, the list stays as it is.
  if (state.reservation === undefined && groups.size === 0 && !lends && open.every((job) => job.parent === undefined)) {
    const can = open.map((job) => canStart(read(job).facts));
    const none = !can.includes(true);
    if (none || !can.includes(false)) {
      const facts = factsOf(() => open.map((job) => ({ job, ...read(job) })));
      return { room, ready: none ? [] : open, blocked: none ? open : [], reservation: null, get facts() { return facts(); }, held: new Set(), needed, loans: [], inLoan };
    }
  }
  const listed: Candidate[] = [];
  for (const job of open) {
    if (grouped(job)) {
      const item = units.get(job.group as string)?.find((each) => each.job.id === job.id);
      if (item !== undefined) listed.push(item);
    } else if (parentRuns(job)) {
      const { top, facts } = read(job);
      listed.push({ job, top, facts, can: canStart(facts) });
    }
  }
  // A job whose parent runs on a loan cannot start. The long loop above does not ask this for each job.
  const candidates = inLoan.size === 0 ? listed : listed.map((item) => (inLoan.has(item.job.id) ? { ...item, can: false } : item));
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
    const { job: first, facts: { claim: hold, reserve: more } } = reserved;
    const own = grouped(first) ? first.group : undefined;
    // The free amounts for the first job, with its reserve. The long loop of the candidates reads them.
    const left: Record<string, number> = {};
    for (const key of Object.keys(hold)) left[key] = freeOf(room, key) + (more?.[key] ?? 0);
    for (const { job, top, facts } of candidates) {
      if (job.id === first.id || (own !== undefined && job.group === own) || !top || needed.has(job.id)) continue;
      const takes = Object.entries(facts.claim).some(([key, amount]) => amount > 0 && (hold[key] ?? 0) > 0 && (left[key] ?? 0) - amount < (hold[key] ?? 0));
      if (takes) held.add(job.id);
    }
  }
  const alone = (item: Candidate): boolean => item.can && !held.has(item.job.id);
  // A job of a group starts only when each waiting job of the group can start.
  const ready: Job[] = [];
  const blocked: Job[] = [];
  for (const item of candidates) ((grouped(item.job) ? (units.get(item.job.group as string) ?? []).every(alone) : alone(item)) ? ready : blocked).push(item.job);
  const facts = factsOf(() => candidates);
  const canBorrow = ({ job, facts: { short, over, safe }, can }: Candidate): boolean =>
    !can && job.loanMs !== undefined && job.group === undefined && !inLoan.has(job.id) && !held.has(job.id) && over.length === 0 && (safe || !rules.safeOrder) && short.every(({ resource, amount, free }) => amount <= free + (lendable?.[resource] ?? 0));
  const loans = lends ? candidates.filter(canBorrow).map((item) => item.job) : [];
  return { room, ready, blocked, reservation: reserved?.job ?? null, get facts() { return facts(); }, held, needed, loans, inLoan };
}

/**
 * This function gives the read of the facts of the start of each job by id, with the root of each job. The first read makes the map.
 * Only the explain query and the records of the picks read it, so a plain tick makes no map.
 */
function factsOf(items: () => readonly Pick<Candidate, "job" | "top" | "facts">[]): () => ReadonlyMap<string, StartFacts> {
  let map: ReadonlyMap<string, StartFacts> | undefined;
  return () => (map ??= new Map(items().map(({ job, top, facts }) => [job.id, top && facts.root !== job.id ? { ...facts, root: job.id } : facts])));
}

/**
 * This function examines the loan of a choice, and gives its positive amounts. A loan has each part of the draw that is above the free amounts.
 * It is not above the draw, and it is not above the room to lend.
 *
 * @throws RangeError when the loan is not good
 */
function loanOf(loan: Amounts, facts: StartFacts | undefined, lendable: Amounts | undefined, name: string): Amounts {
  const draw = facts?.draw ?? {};
  const free = new Map((facts?.short ?? []).map((short) => [short.resource, short.free]));
  for (const key of new Set([...Object.keys(draw), ...Object.keys(loan)])) {
    const amount = loan[key] ?? 0;
    const least = free.has(key) ? (draw[key] ?? 0) - Math.max(0, free.get(key) ?? 0) : 0;
    if (!(amount >= least && amount <= Math.min(draw[key] ?? 0, lendable?.[key] ?? 0))) throw new RangeError(`${name} with a loan of ${String(loan[key] ?? 0)} of ${key}, which is not a good loan.`);
  }
  return Object.fromEntries(Object.entries(loan).filter(([, amount]) => amount > 0));
}

/** This function does one tick with a resolved policy. */
export function tickWith(before: SchedulerState, policy: ResolvedPolicy, now: number, rules: TickRules = TICK_RULES, options: TickOptions = {}): TickResult {
  if (typeof now !== "number" || !Number.isFinite(now)) throw new RangeError("The time of a tick is a finite number.");
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  // The loans that end come back first, so their room is free for the queue of this tick.
  const { state: first, ends } = takeLoansBack(before, now);
  let state = first;
  const originalOf = (id: string): Job | undefined => state.waiting.findLast((job) => job.id === id);
  const reader = startReader();
  let open = (state === before ? options.open : undefined) ?? openJobs(state, now, options.outside);
  let running: readonly RunningJob[] = state.running;
  // The rules of the loans and the reserves read this value. It changes only when a job with a loan or a reserve starts.
  let extras = extrasOf(running);
  const seed = deriveSeed(state.seed, `tick ${state.ticks}`);
  const picks: JobPick[] = [];
  for (let choices = options.choices ?? Number.POSITIVE_INFINITY; choices > 0 && picks.length < limit; choices -= 1) {
    const gate = startGate(state, open, running, now, rules, reader, extras);
    const { room, ready, blocked, needed, loans } = gate;
    if (ready.length === 0 && loans.length === 0) break;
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
      ...(state.lendable === undefined ? {} : { lendable: state.lendable, loans: loans.map((job) => job.id) }),
    };
    const choice = policy.definition.next(view, policy.params);
    if (choice === null) break;
    const job = originalOf(choice.job);
    const name = `The policy ${policy.definition.kind} chose the job ${String(choice.job)}`;
    if (job === undefined || !(choice.loan === undefined ? ready : loans).some((item) => item.id === choice.job)) {
      throw new RangeError(`${name}, which cannot start now${choice.loan === undefined ? "" : " with a loan"}.`);
    }
    const loan = choice.loan === undefined ? undefined : loanOf(choice.loan, gate.facts.get(job.id), state.lendable, name);
    // The choice of one job of a group starts each ready job of the group: the chosen job first, then the others in the order of the state.
    const group = rules.groups === false ? undefined : job.group;
    const members = group === undefined ? [job] : [job, ...ready.filter((item) => item.group === group && item.id !== job.id).map((item) => originalOf(item.id) ?? item)];
    if (picks.length + members.length > limit) break;
    options.observe?.({ tick: state.ticks, now, waiting: state.waiting, gate, choice: loan === undefined ? choice : { ...choice, loan }, members, rules });
    const started = members.map((member): RunningJob => (loan === undefined ? { job: member, start: now } : { job: member, start: now, loan: { amounts: loan, until: now + (member.loanMs ?? 0) } }));
    if (state.lendable !== undefined) state = { ...state, lendable: lendableAfterStart(state.lendable, running, started) };
    running = [...running, ...started];
    if (extrasOf(started) !== NO_EXTRAS) extras = extrasOf(running);
    for (const member of members) picks.push({ tick: state.ticks, at: now, job: member.id, queue: member.queue, levels: choice.levels ?? [], ...(loan === undefined ? {} : { loan }) });
    if (picks.length >= limit) break;
    const ids = new Set(members.map((member) => member.id));
    open = open.filter((item) => !ids.has(item.id));
  }
  const started = new Set(picks.map((pick) => pick.job));
  // A nested job that started can use the room that its parent lent. Then the loan ends in this tick too.
  const { state: after, ends: late } = takeLoansBack({ ...state, waiting: started.size === 0 ? state.waiting : state.waiting.filter((job) => !started.has(job.id)), running }, now, picks.length);
  const loanEnds = [...ends, ...late];
  return { picks, state: { ...after, ticks: state.ticks + 1 }, ...(loanEnds.length === 0 ? {} : { loanEnds }) };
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
 * - The `reserve` of a job is room above the capacity for that job and the jobs inside it. No other start uses it.
 * - A policy can start a job with a loan of the room that the running jobs do not use. At the end of a loan, the next tick takes it back.
 *   The job then runs on in its own room, or its run stops and it waits again with no loan.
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
