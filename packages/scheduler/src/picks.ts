/**
 * The records of the picks. Each record tells the job, the worker, the rule that chose the job and the jobs that the pick passed.
 * The plan of the next hour is a list of such records. The comparison of two plans tells the change of each job.
 */
import type { WaitReason } from "./explain.ts";
import { forwardRunWith, type ForwardInput, type Unplanned } from "./forward.ts";
import type { Job, SchedulerState } from "./model.ts";
import { POLICIES } from "./policies.ts";
import { resolvePolicy, type PickLevel, type PolicyParams, type PolicyRegistry, type PolicySpec, type ResolvedPolicy } from "./policy.ts";
import type { JobTimes } from "./state-at.ts";
import { TICK_RULES, tickWith, type PickStep, type TickResult } from "./tick.ts";

/**
 * One reason that a pick passed a job. The kinds are the kinds of `WaitReason` of the explain query.
 *
 * - `policy`: the job can start, but the rule chose the pick first.
 * - `capacity`, `room`, `safe-order`, `reservation`, `loan` and `group`: the job cannot start at the time of the pick.
 */
export type PassReason = Extract<WaitReason, { readonly kind: "capacity" | "room" | "safe-order" | "reservation" | "loan" | "group" | "policy" }>;

/** One job that a pick passed: the job waited before the picked job, and it did not start with the pick. */
export interface PassedJob {
  readonly job: string;
  readonly queue: string;
  /** The time, in milliseconds, from which the job waits. For a job with dependencies, the time is not before the end of its last dependency. */
  readonly since: number;
  /** The reasons that the pick passed the job. */
  readonly reasons: readonly PassReason[];
}

/** The rule that chose a pick. */
export interface PickRule {
  /** The kind of the policy. */
  readonly policy: string;
  /** The value of each active param of the policy. */
  readonly params: PolicyParams;
  /** The facts of each level of the tree at the pick, from the policy. A policy can give an empty list. */
  readonly levels: readonly PickLevel[];
  /** The id of the job that the policy chose. For a job of a group, it can be another job of the group. */
  readonly chosen: string;
  /** The count of the jobs that could start at the pick, with the chosen job. For a pick with a loan, the jobs that could borrow count too. */
  readonly choices: number;
}

/** The record of one pick: the job, the worker, the rule that chose the job and the jobs that the pick passed. */
export interface PickRecord {
  /** The number of the tick, from 0. */
  readonly tick: number;
  /** The time of the pick, in milliseconds. */
  readonly at: number;
  readonly job: string;
  readonly queue: string;
  /** The id of the worker of the pick, or `null` when the pick has no worker. A plan with lanes gives the lane of each pick. */
  readonly worker: string | null;
  readonly rule: PickRule;
  /** The amounts that the job borrowed, or no value for a start with no loan. */
  readonly loan?: Readonly<Record<string, number>> | undefined;
  /** The jobs that the pick passed, from the job that waited longest. */
  readonly passed: readonly PassedJob[];
}

/** The result of a tick with the record of each pick. */
export interface RecordedTick extends TickResult {
  /** The record of each pick, in the order of the picks. */
  readonly records: readonly PickRecord[];
}

/** This function gives the reasons that a job cannot start, from the start gate of a step. */
function blockReasons(job: Job, step: PickStep): PassReason[] {
  const { gate, rules } = step;
  const own = (id: string): PassReason[] => {
    const facts = gate.facts.get(id);
    const reasons: PassReason[] = [];
    for (const over of facts?.over ?? []) reasons.push({ kind: "capacity", resource: over.resource, claim: over.claim, capacity: over.capacity });
    for (const short of facts?.short ?? []) reasons.push({ kind: "room", resource: short.resource, amount: short.amount, free: short.free });
    if (facts !== undefined && !facts.safe && rules.safeOrder) reasons.push({ kind: "safe-order" });
    if (gate.held.has(id) && gate.reservation !== null) reasons.push({ kind: "reservation", job: gate.reservation.id });
    if (id === job.id && job.parent !== undefined && gate.inLoan.has(id)) reasons.push({ kind: "loan", job: job.parent });
    return reasons;
  };
  const reasons = own(job.id);
  const group = job.group;
  if (reasons.length > 0 || group === undefined || rules.groups === false) return reasons;
  const jobs = gate.blocked.filter((member) => member.group === group && member.id !== job.id && own(member.id).length > 0).map((member) => member.id);
  return jobs.length === 0 ? reasons : [{ kind: "group", group, jobs }];
}

/**
 * This function gives the jobs that a step passed. Such a job waited before the chosen job. Its `since` is earlier, or the
 * times are equal and the job is earlier in the state. A job that starts in the step is not passed.
 */
function passedJobs(step: PickStep): PassedJob[] {
  const order = new Map(step.waiting.map((job, index) => [job.id, index]));
  const ready = new Set(step.gate.ready.map((job) => job.id));
  const chosen = [...step.gate.ready, ...step.gate.loans].find((job) => job.id === step.choice.job);
  if (chosen === undefined) return [];
  const starts = new Set(step.members.map((job) => job.id));
  const place = (job: Job): number => order.get(job.id) ?? Number.POSITIVE_INFINITY;
  const before = (a: Job, b: Job): boolean => a.since < b.since || (a.since === b.since && place(a) < place(b));
  return [...step.gate.ready, ...step.gate.blocked]
    .filter((job) => !starts.has(job.id) && before(job, chosen))
    .sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0))
    .map((job) => ({ job: job.id, queue: job.queue, since: job.since, reasons: ready.has(job.id) ? [{ kind: "policy" }] : blockReasons(job, step) }));
}

/** This function gives the record of each job that starts in a step. */
function stepRecords(step: PickStep, policy: ResolvedPolicy, worker: string | null): PickRecord[] {
  const rule: PickRule = {
    policy: policy.definition.kind,
    params: policy.params,
    levels: step.choice.levels ?? [],
    chosen: step.choice.job,
    choices: step.gate.ready.length + (step.choice.loan === undefined ? 0 : step.gate.loans.length),
  };
  const passed = passedJobs(step);
  const loan = step.choice.loan === undefined ? {} : { loan: step.choice.loan };
  return step.members.map((job) => ({ tick: step.tick, at: step.now, job: job.id, queue: job.queue, worker, rule, ...loan, passed }));
}

/**
 * This function does one tick, as `tick` does, and it also gives the record of each pick. The picks and the state are the
 * picks and the state of `tick`.
 *
 * - The rule of a record is the policy with its params, the levels of its choice and the job that it chose.
 * - The passed jobs of a record waited before the picked job. A job that could start has the reason `policy`.
 *   A job that could not start has the reasons of the explain query.
 * - A job that waits for a dependency or for its parent is not passed. The explain query gives its reasons.
 * - The worker of each record is `null`, because a tick has no workers. The plan of the picks gives the lane of each pick.
 * - The function is pure.
 *
 * @param state - The state before the tick.
 * @param policy - The policy as data.
 * @param now - The time of the tick, in milliseconds.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @throws RangeError when the policy has a problem, when it chooses a job that cannot start, or when the time is not finite
 */
export function recordTick(state: SchedulerState, policy: PolicySpec, now: number, registry: PolicyRegistry = POLICIES): RecordedTick {
  const resolved = resolvePolicy(policy, registry);
  const records: PickRecord[] = [];
  const result = tickWith(state, resolved, now, TICK_RULES, { observe: (step) => records.push(...stepRecords(step, resolved, null)) });
  return { ...result, records };
}

/** The length of a plan when its input gives no horizon: one hour, in milliseconds. */
export const PLAN_HORIZON_MS = 3_600_000;

/** The input of a plan: the input of a forward run. The default horizon is one hour. */
export interface PlanInput extends Omit<ForwardInput, "horizonMs"> {
  /** The length of the plan, in milliseconds. The default is `PLAN_HORIZON_MS`, one hour. */
  readonly horizonMs?: number | undefined;
}

/** One pick of a plan: the record of the pick with its planned end. The time `at` is the planned start. */
export interface PlannedPick extends PickRecord {
  /** The place of the pick in the plan, from 1. */
  readonly rank: number;
  /** The time, in milliseconds, from which the job can start. It is not before the end of its last dependency or the start of its parent. */
  readonly since: number;
  /** The planned end, in milliseconds. */
  readonly end: number;
}

/** A plan: the picks of a policy from a start to a horizon, each with its record. */
export interface Plan {
  /** The time of the first tick, in milliseconds. */
  readonly start: number;
  /** The end of the horizon, in milliseconds. */
  readonly horizonEnd: number;
  /** The jobs that run at the start, in the order of the state, each with its planned end. They hold no lane, so their worker is `null`. */
  readonly running: readonly JobTimes[];
  /** The picks in their order. */
  readonly picks: readonly PlannedPick[];
  /** The jobs that do not start before the horizon, each with the reason. */
  readonly unplanned: readonly Unplanned[];
}

/**
 * This function gives the plan of a policy from a start to a horizon, as a list of pick records. The default horizon is one hour.
 *
 * - The plan is the forward run of `forwardRun`, with the record of each pick. Each pick of the run has one record.
 * - With lanes, the worker of each record is its lane. Without lanes, the worker is `null`. A nested job takes no lane, so its worker is `null` too.
 * - The plan has the times of each job that runs at the start, so `stateAt` gives the place of each job at a time.
 *   A job that runs at the start and stops at the end of its loan is not in that list. It is a pick, or it is not in the plan.
 * - The function is pure. The same input gives the same plan.
 *
 * @param input - The input of the plan. Check it first with `forwardProblems`, with a horizon.
 * @param registry - The definitions of the policies. The default has the policies of the package.
 * @throws RangeError when the input has a problem
 */
export function planPicks(input: PlanInput, registry: PolicyRegistry = POLICIES): Plan {
  const forward: ForwardInput = { ...input, horizonMs: input.horizonMs ?? PLAN_HORIZON_MS };
  const records = new Map<string, PickRecord>();
  // The run checks the input first, so the policy resolves only for a good input.
  let resolved: ResolvedPolicy | undefined;
  const run = forwardRunWith(forward, registry, (step) => {
    resolved ??= resolvePolicy(input.policy, registry);
    // The pick of the run has the lane of each job, so the records of the step need no worker.
    for (const record of stepRecords(step, resolved, null)) records.set(record.job, record);
  });
  const jobs = new Map([...input.state.waiting, ...input.state.running.map((each) => each.job)].map((job) => [job.id, job]));
  const ended = new Map(input.state.ended.map((job) => [job.id, job.end]));
  const starts = new Map([...input.state.running.map(({ job, start }) => [job.id, start] as const), ...run.picks.map((pick) => [pick.job, pick.start] as const)]);
  const planned = new Map([...Object.entries(input.outside ?? {}), ...Object.entries(run.ends)]);
  const picks = run.picks.map((pick): PlannedPick => {
    const record = records.get(pick.job);
    const job = jobs.get(pick.job);
    if (record === undefined || job === undefined) throw new RangeError(`The pick of the job ${pick.job} has no record.`);
    const deps = job.deps.map((dep) => planned.get(dep) ?? ended.get(dep) ?? job.since);
    const inside = job.parent === undefined ? job.since : (starts.get(job.parent) ?? job.since);
    const since = Math.min(Math.max(job.since, inside, ...deps), pick.start);
    return { ...record, worker: pick.lane, since, at: pick.start, rank: pick.rank, end: pick.end };
  });
  // A job that a loan stopped waits again, so its place comes from its new pick or from the list of the jobs with no pick.
  const again = new Set([...run.picks, ...run.unplanned].map((each) => each.job));
  const running = input.state.running.filter(({ job }) => !again.has(job.id)).map(({ job, start }): JobTimes => {
    const end = Math.max(run.ends[job.id] ?? start, start);
    return { job: job.id, queue: job.queue, worker: null, since: Math.min(job.since, start), at: start, end };
  });
  return { start: input.start, horizonEnd: run.horizonEnd, running, picks, unplanned: run.unplanned };
}

/** The place of one job in one plan. */
export interface PlanSlot {
  /** The place of the pick in the plan, from 1. */
  readonly rank: number;
  readonly worker: string | null;
  /** The planned start and end, in milliseconds. */
  readonly start: number;
  readonly end: number;
}

/**
 * The kind of the change of one job from the base plan to the other plan.
 *
 * - `same`: the job has the same start, worker and end.
 * - `earlier` and `later`: the job starts earlier or later.
 * - `worker`: the job starts at the same time on another worker.
 * - `end`: the job starts at the same time on the same worker, but its planned end changes.
 * - `order`: the job has the same start, worker and end, but another place in the order of the picks.
 * - `added`: only the other plan starts the job.
 * - `dropped`: only the base plan starts the job.
 */
export type PlanChangeKind = "same" | "earlier" | "later" | "worker" | "end" | "order" | "added" | "dropped";

/** The change of one job from the base plan to the other plan. */
export interface PlanChange {
  readonly job: string;
  readonly kind: PlanChangeKind;
  /** The place of the job in the base plan, or `null`. */
  readonly base: PlanSlot | null;
  /** The place of the job in the other plan, or `null`. */
  readonly other: PlanSlot | null;
  /** The start in the other plan less the start in the base plan, in milliseconds, or `null` when one plan does not start the job. */
  readonly shiftMs: number | null;
  /** The rank in the other plan less the rank in the base plan, or `null` when one plan does not start the job. */
  readonly rankShift: number | null;
}

/** The facts of a pick that the comparison reads. Each `PlannedPick` has them. */
export type ComparedPick = Pick<PlannedPick, "job" | "rank" | "worker" | "at" | "end">;

/** The plan that the comparison reads: its picks in their order. Each `Plan` is such a plan. */
export interface ComparedPlan {
  readonly picks: readonly ComparedPick[];
}

/** The comparison of two plans. */
export interface PlanComparison {
  /** The change of each job: the jobs of the base plan in its order, then the jobs that only the other plan starts. */
  readonly changes: readonly PlanChange[];
  /** The count of the jobs of each kind of change. */
  readonly counts: Readonly<Record<PlanChangeKind, number>>;
}

/** This function gives the place of a pick in its plan. */
function slotOf(pick: ComparedPick): PlanSlot {
  return { rank: pick.rank, worker: pick.worker, start: pick.at, end: pick.end };
}

/** This function gives the kind of the change of one job. */
function changeKind(base: PlanSlot | null, other: PlanSlot | null): PlanChangeKind {
  if (base === null) return "added";
  if (other === null) return "dropped";
  if (other.start < base.start) return "earlier";
  if (other.start > base.start) return "later";
  if (other.worker !== base.worker) return "worker";
  if (other.end !== base.end) return "end";
  return other.rank === base.rank ? "same" : "order";
}

/** This function refuses a plan that has a job two times, because the comparison gives one change for each job. */
function checkJobs(plan: ComparedPlan, name: string): void {
  const seen = new Set<string>();
  for (const pick of plan.picks) {
    if (seen.has(pick.job)) throw new RangeError(`The ${name} plan has the job ${pick.job} two times.`);
    seen.add(pick.job);
  }
}

/**
 * This function compares two plans job by job, for a what-if view: the base plan and a plan with another policy or state.
 * It is pure. It reads only the job, the rank, the worker and the times of each pick, so a host can give rows of its own.
 *
 * - The comparison of a plan with itself has only the kind `same`.
 * - Each job that is not `same` has its new place in `other`. Thus the changes of the base plan give the order of the other plan.
 * - The swapped comparison has the opposite kinds: `earlier` for `later`, and `added` for `dropped`.
 *
 * @throws RangeError when a plan has a job two times
 */
export function comparePlans(base: ComparedPlan, other: ComparedPlan): PlanComparison {
  checkJobs(base, "base");
  checkJobs(other, "other");
  const otherSlots = new Map(other.picks.map((pick) => [pick.job, slotOf(pick)]));
  const baseJobs = new Set(base.picks.map((pick) => pick.job));
  const change = (job: string, from: PlanSlot | null, to: PlanSlot | null): PlanChange => ({
    job,
    kind: changeKind(from, to),
    base: from,
    other: to,
    shiftMs: from === null || to === null ? null : to.start - from.start,
    rankShift: from === null || to === null ? null : to.rank - from.rank,
  });
  const changes = [
    ...base.picks.map((pick) => change(pick.job, slotOf(pick), otherSlots.get(pick.job) ?? null)),
    ...other.picks.filter((pick) => !baseJobs.has(pick.job)).map((pick) => change(pick.job, null, slotOf(pick))),
  ];
  const counts: Record<PlanChangeKind, number> = { same: 0, earlier: 0, later: 0, worker: 0, end: 0, order: 0, added: 0, dropped: 0 };
  for (const item of changes) counts[item.kind] += 1;
  return { changes, counts };
}
