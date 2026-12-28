/**
 * The policy of a lease broker: a queue of leases with a hold for its first request.
 *
 * One tick reads the queue one time, from the first job to the last job:
 *
 * - A nested job, and a job that a running job waits for, come first. The hold does not stop them. A nested job that does not fit keeps the free room that it can use.
 * - Then come the urgent jobs, for example the jobs that a person waits on. The aging does not lift another job above them.
 * - Then comes the priority less the aging of the wait, in whole steps. A tie goes to the earlier `since`, and then to the lower id.
 * - A job that fits starts. The first job of the queue gets a hold when it does not fit and it waited long enough. An urgent job gets it at once.
 *
 * With a hold, a later job starts only when it cannot delay the first job:
 *
 * - The hold starts at the first estimated end of a running job after which the first job fits. Its extra room is the free room at that time less the first job.
 * - A later job starts when its estimated end is not after the start of the hold, or when it fits in the extra room.
 * - With no such end, the hold has no start. Then a later job starts when its estimated end is in `backfillMs`.
 *   It also starts when the jobs that passed the first job stay in their part of its room. The param `openHold` tells that room: the needs or the claim of the first job.
 * - The rule cannot tell the end of a job with an unknown length. Such a job starts while the first job waited at most `unknownWaitMs`, and later only in the extra room.
 *
 * Only the first job of the queue at the start of the tick gets a hold. When that job starts, the second job gets its hold at a later time.
 * Two ticks at one time read the queue as one tick.
 *
 * With `loanMaxMs`, a job that does not fit can start in the room that the running jobs do not use:
 *
 * - The job has a `loanMs` of at most `loanMaxMs`. Its draw fits in the free room with the room to lend.
 * - The loan has the part of the draw above the free room. The job has its usual place in the queue, and it does not delay the first job.
 * - The estimate of a run on a loan is not after the end of the loan, also for a job of an unknown length. A start with no loan keeps its own estimate.
 */
import type { SpaceParam } from "@mark1russell7/strategy-space";
import { drawnOf, type TreeFacts } from "../lease-tree.ts";
import type { Job, RunningJob } from "../model.ts";
import { NO_HISTORY, numberParam, type PolicyChoice, type PolicyDefinition, type PolicyParams, type PolicyView } from "../policy.ts";
import { ranked } from "../rank.ts";
import { addTo, capacityOf, freeOf, groupStartFacts, roomOf, startFacts, type Amounts, type StartFacts } from "../room.ts";
import { ESTIMATE_PARAMS, UNIT_PARAM, doneTimes, probabilityOf } from "../single-queue/policy.ts";
import { sizeRemaining } from "../size.ts";

/** One day, in milliseconds. */
const DAY_MS = 86_400_000;

/** The largest time of a param: 365 days, in milliseconds. */
const YEAR_MS = 365 * DAY_MS;

/**
 * The params of the lease queue. The last params are the params of the estimate of a size, and the unit of the sizes (`unitMs`).
 *
 * - `agingMs`: each full wait of this length lowers the priority number of a job by 1.
 * - `headWaitMs`: the wait after which the first job of the queue gets a hold. An urgent job does not wait for it.
 * - `backfillMs`: the longest estimated length of a job that passes a hold with no start.
 * - `unknownWaitMs`: the wait of the first job up to which a job of an unknown length can start before it.
 * - `unknownMs`: an estimate of this length or more tells that the length of a job is unknown.
 * - `urgentMaxPriority`: the largest priority number of an urgent job.
 * - `openHold`: the room that a hold with no start keeps for the first job. The value `needs` keeps its needs, and `claim` keeps its claim.
 * - `loanMaxMs`: the longest `loanMs` of a job that gets a loan. With 0, no job gets a loan.
 */
const LEASE_QUEUE_PARAMS: readonly SpaceParam[] = [
  { name: "agingMs", kind: "real", min: 1, max: YEAR_MS, default: 60_000, scale: "log" },
  { name: "headWaitMs", kind: "real", min: 0, max: YEAR_MS, default: 60_000 },
  { name: "backfillMs", kind: "real", min: 0, max: YEAR_MS, default: 600_000 },
  { name: "unknownWaitMs", kind: "real", min: 0, max: YEAR_MS, default: 600_000 },
  { name: "unknownMs", kind: "real", min: 1, max: YEAR_MS, default: YEAR_MS, scale: "log" },
  { name: "urgentMaxPriority", kind: "real", min: -1000, max: 1000, default: -100 },
  { name: "openHold", kind: "enum", values: ["needs", "claim"], default: "needs" },
  { name: "loanMaxMs", kind: "real", min: 0, max: YEAR_MS, default: 0 },
  ...ESTIMATE_PARAMS,
  UNIT_PARAM,
];

/** The hold of the first job of the queue. */
export interface LeaseHold {
  /** The first job of the queue. */
  readonly head: Job;
  /** The estimated time at which the first job fits, in milliseconds. It is `undefined` when no end of a running job frees the room. */
  readonly time: number | undefined;
  /** The free room at that time less the first job, by resource. It is the room before the later jobs of the tick. A hold with no time has no extra room. */
  readonly extra: Amounts;
}

/** The result of the walk of one tick over the queue. */
interface Walk {
  /** The next job that starts, or `null`. */
  readonly next: Job | null;
  /** The amounts that the next job borrows, or no value for a start with no loan. */
  readonly loan?: Amounts | undefined;
  readonly hold: LeaseHold | undefined;
}

/** This function tells if each positive amount of a record fits in the room `room`. */
function fitsIn(amounts: Amounts, room: Amounts): boolean {
  return Object.entries(amounts).every(([key, amount]) => !(amount > 0) || amount <= (room[key] ?? 0));
}

/** This function gives the amounts that the end of each running job gives back. The part that its nested jobs took from it stays with them. */
function givesBack(running: readonly Job[]): Map<string, Record<string, number>> {
  const byId = new Map(running.map((job) => [job.id, job]));
  const children = new Map<string, string[]>();
  for (const job of running) if (typeof job.parent === "string" && byId.has(job.parent)) children.set(job.parent, [...(children.get(job.parent) ?? []), job.id]);
  return new Map(
    running.map((job) => {
      const amounts: Record<string, number> = {};
      for (const [key, amount] of Object.entries(job.needs)) {
        const facts: TreeFacts = { children: (id) => children.get(id) ?? [], hold: (id) => byId.get(id)?.needs[key] ?? 0, used: () => 0 };
        amounts[key] = Math.max(0, amount - drawnOf(job.id, facts));
      }
      return [job.id, amounts];
    }),
  );
}

/**
 * This function walks the queue of one tick from its start. The jobs that this tick started are in the walk at their places.
 * So each pick of the tick has the same hold and the same rest of the extra room.
 */
function walk(view: PolicyView, params: PolicyParams): Walk {
  const { now } = view;
  const [agingMs, headWaitMs, backfillMs, unknownWaitMs, unknownMs, urgentMax, loanMaxMs, unitMs] = (["agingMs", "headWaitMs", "backfillMs", "unknownWaitMs", "unknownMs", "urgentMaxPriority", "loanMaxMs", "unitMs"] as const).map((name) => numberParam(params, name)) as [number, number, number, number, number, number, number, number];
  const p = probabilityOf(params);
  const done = doneTimes(view.ended);
  // The rest of a job in milliseconds, or `undefined` for a job of an unknown length. The rest of a run on a loan is not above the rest `most` of the loan.
  const restOf = (job: Job, ranMs: number, most?: number): number | undefined => {
    const before = done.get(job.id) ?? 0;
    if (sizeRemaining(job.size, 0, p, view.seed) * unitMs >= unknownMs) return most;
    return Math.min(most ?? Number.POSITIVE_INFINITY, sizeRemaining(job.size, Math.max(0, ranMs + before) / unitMs, p, view.seed) * unitMs);
  };
  const ready = new Set(view.ready.map((job) => job.id));
  const loans = new Set(view.loans ?? []);
  const needed = new Set(view.needed ?? []);
  const startedIds = new Map(view.running.filter((run) => run.start === now).map((run) => [run.job.id, run]));
  const started = [...startedIds.values()].map((run) => run.job);
  const inside = (job: Job): boolean => job.parent !== undefined || needed.has(job.id);
  const urgent = (job: Job): boolean => job.priority <= urgentMax;
  const waited = (job: Job): number => Math.max(0, now - job.since);
  const order = ranked([...view.ready, ...(view.blocked ?? []), ...started], (job) => [inside(job) ? 0 : 1, urgent(job) ? 0 : 1, job.priority - Math.floor(waited(job) / agingMs)]);

  const running: RunningJob[] = view.running.filter((run) => run.start !== now);
  const capacity = capacityOf(view.resources);
  let room = roomOf(capacity, running.map((run) => run.job));
  const free: Record<string, number> = {};
  for (const resource of Object.keys(capacity)) free[resource] = freeOf(room, resource);
  const kept: Record<string, number> = {};
  let hold: LeaseHold | undefined;
  // The room that a hold with no start keeps for the first job: its needs or its claim, less its reserve.
  let keeps: Amounts = {};
  let rest: Record<string, number> = {};
  let first = true;

  /** This function gives the hold of the first job: the running jobs end in the order of their estimated ends, until the job fits. */
  const holdOf = (head: Job, claim: Amounts, open: Amounts): LeaseHold => {
    const back = givesBack(running.map((run) => run.job));
    const ends = running
      .map((run) => ({ job: run.job, late: startedIds.has(run.job.id) ? 1 : 0, end: now + (restOf(run.job, now - run.start, run.loan === undefined ? undefined : Math.max(0, run.loan.until - now)) ?? 0) }))
      .sort((a, b) => a.end - b.end || a.late - b.late || a.job.since - b.job.since || (a.job.id < b.job.id ? -1 : 1));
    const left: Record<string, number> = { ...open };
    for (const { job, end } of ends) {
      addTo(left, back.get(job.id) ?? {});
      if (fitsIn(claim, left)) return { head, time: end, extra: Object.fromEntries(Object.entries(left).map(([key, value]) => [key, value - (claim[key] ?? 0)])) };
    }
    return { head, time: undefined, extra: {} };
  };

  /**
   * This function tells if a later job can pass a hold with no time. The jobs that started after the first job came took a part of its room.
   * The rest of its room is with jobs that the queue cannot order. A later job stays in the size of that rest, together with the jobs that passed.
   * A later job takes its own reserve first, and that room is not room of the first job.
   */
  const passesOpenHold = (head: Job, claim: Amounts, open: Amounts, reserve: Amounts | undefined): boolean => {
    const back = givesBack(running.map((run) => run.job));
    const passed = running.filter((run) => run.start > head.since);
    return Object.entries(claim).every(([key, all]) => {
      const need = keeps[key];
      if (need === undefined) return true;
      const own = reserve?.[key] ?? 0;
      const amount = Math.max(0, all - own);
      const left = (open[key] ?? 0) - own;
      const held = passed.reduce((sum, run) => sum + (back.get(run.job.id)?.[key] ?? 0), 0);
      const outside = need - left - held;
      return outside > 0 ? held + amount <= outside : left - amount >= need;
    });
  };

  /** This function tells if a job after the first job can start, with the time of its loan when it borrows. The nested jobs come before the first job, so no hold stops them. It takes the room of such a job from the extra room. */
  const passes = (unit: readonly Job[], { claim, reserve }: StartFacts, open: Amounts, loanMs?: number): boolean => {
    if (hold === undefined) return true;
    const rests = unit.map((job) => restOf(job, 0, loanMs));
    const unknown = rests.includes(undefined);
    if (unknown && !urgent(hold.head) && waited(hold.head) <= unknownWaitMs) return true;
    if (!unknown && now + Math.max(...rests.map((value) => value ?? 0)) <= (hold.time ?? now + backfillMs)) return true;
    if (hold.time === undefined) return passesOpenHold(hold.head, claim, open, reserve);
    // A job takes its own reserve first, and the rest of its claim comes from the extra room.
    const takes = reserve === undefined ? claim : Object.fromEntries(Object.entries(claim).map(([key, amount]) => [key, Math.max(0, amount - (reserve[key] ?? 0))]));
    if (!fitsIn(takes, rest)) return false;
    for (const [key, amount] of Object.entries(takes)) rest[key] = (rest[key] ?? 0) - amount;
    return true;
  };

  const placed = new Set<string>();
  for (const job of order) {
    if (placed.has(job.id)) continue;
    // The jobs of a group start together, so they have the place of their first job.
    const unit = typeof job.group === "string" ? order.filter((each) => each.group === job.group && startedIds.has(each.id) === startedIds.has(job.id)) : [job];
    for (const member of unit) placed.add(member.id);
    const facts: StartFacts = unit.length > 1 ? groupStartFacts(room, unit) : startFacts(room, job);
    // A job above the capacity does not fit at any time, so it does not hold the queue.
    if (facts.over.length > 0 && !startedIds.has(job.id)) continue;
    const inner = inside(job);
    const top = first && !inner;
    if (!inner) first = false;
    const open: Record<string, number> = { ...free };
    if (!inner) for (const [key, amount] of Object.entries(kept)) open[key] = (open[key] ?? 0) - amount;
    if (facts.reserve !== undefined) addTo(open, facts.reserve);
    const fits = fitsIn(facts.draw, open);
    const starts = (fits || startedIds.has(job.id)) && passes(unit, facts, open);
    if (startedIds.has(job.id)) {
      running.push(...unit.map((member) => startedIds.get(member.id) ?? { job: member, start: now }));
      room = roomOf(capacity, running.map((run) => run.job));
      for (const [key, amount] of Object.entries(facts.draw)) free[key] = (free[key] ?? 0) - amount;
      continue;
    }
    if (starts && ready.has(job.id)) return { next: job, hold };
    // A job that a pick of this tick passed gets no loan in this tick. So the walk has each start before it, and its facts are the facts of the gate.
    if (!fits && running.length === view.running.length && loans.has(job.id) && (job.loanMs ?? Number.POSITIVE_INFINITY) <= loanMaxMs) {
      // The gate of the tick reads the free room. The kept room of a nested job is not free here, so the walk examines the draw again.
      const loan = Object.fromEntries(Object.entries(facts.draw).flatMap(([key, amount]) => (amount > (open[key] ?? 0) ? [[key, amount - Math.max(0, open[key] ?? 0)]] : [])));
      if (Object.entries(loan).every(([key]) => (facts.draw[key] ?? 0) <= (open[key] ?? 0) + (view.lendable?.[key] ?? 0)) && passes(unit, facts, open, job.loanMs)) return { next: job, hold, loan };
    }
    if (inner && !fits) for (const [key, amount] of Object.entries(facts.draw)) kept[key] = (kept[key] ?? 0) + Math.min(amount, Math.max(0, (free[key] ?? 0) - (kept[key] ?? 0)));
    if (top && (urgent(job) || waited(job) > headWaitMs)) {
      hold = holdOf(job, facts.claim, open);
      keeps = Object.fromEntries(Object.entries(params["openHold"] === "claim" ? facts.claim : job.needs).map(([key, amount]) => [key, Math.max(0, amount - (facts.reserve?.[key] ?? 0))]));
      rest = { ...hold.extra };
    }
  }
  return { next: null, hold };
}

/**
 * This function gives the hold of the first job of a view under the lease queue, or `undefined` when no job has one.
 *
 * @param view - The view of one pick.
 * @param params - The resolved params of the lease queue policy.
 */
export function leaseHoldOf(view: PolicyView, params: PolicyParams): LeaseHold | undefined {
  return walk(view, params).hold;
}

/** This function gives the next job of the lease queue policy. */
function leaseQueue(view: PolicyView, params: PolicyParams): PolicyChoice | null {
  const { next, loan } = walk(view, params);
  if (next === null) return null;
  return loan === undefined ? { job: next.id } : { job: next.id, loan };
}

/**
 * The lease queue policy: the grants of a lease broker as one policy of the tick.
 *
 * - A nested job goes first, then an urgent job, then the lowest priority number less the aging of the wait.
 * - The first job of the queue gets a hold after `headWaitMs`. Then a later job starts only when it cannot delay the first job.
 * - A job of an unknown length has an estimate of `unknownMs` or more.
 * - With `loanMaxMs`, a short job can borrow the room that the running jobs do not use. With no such param, no job borrows.
 */
export const LEASE_QUEUE_POLICY: PolicyDefinition = { kind: "lease-queue", params: LEASE_QUEUE_PARAMS, next: leaseQueue, historyMs: NO_HISTORY };
