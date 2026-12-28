/**
 * The loans. A running job can hold more room than it uses. The state tells this room in `lendable`, from a measure of the host.
 * A policy can start a short job in that room for a limited time. The tick takes the loan back at its end.
 *
 * A loan makes the free amounts of the engine smaller than 0. So no other job starts in the room until the room is there again.
 */
import type { EndedJob, Job, RunningJob, SchedulerState } from "./model.ts";
import { capacityOf, extrasOf, freeOf, keepsOrder, reserveOf, roomOf, type Amounts } from "./room.ts";

/**
 * The way that a loan ended.
 *
 * - `returned`: at the end of the loan, the job fits with no loan. It runs on as a job in its own room.
 * - `expired`: at the end of the loan, the job does not fit, or no safe order stays with the job. The run stops, and the job waits again.
 * - `early`: the other running jobs use the room before the end of the loan. The run stops, and the job waits again.
 */
export type LoanEndKind = "returned" | "expired" | "early";

/** One loan that a tick took back. */
export interface LoanEnd {
  /** The number of the tick, from 0. */
  readonly tick: number;
  /** The time of the tick, in milliseconds. */
  readonly at: number;
  /** The id of the job. */
  readonly job: string;
  /** The id of the queue of the job. */
  readonly queue: string;
  readonly end: LoanEndKind;
  /**
   * The count of the picks of the tick that came before this end. The value is 0 for a loan that ended before the first pick.
   * So a host can put the ends and the picks of a tick in their order. A job can end its loan and start again in one tick.
   */
  readonly afterPicks: number;
}

/** The state after the loans came back, and the loans that ended. */
export interface LoansBack {
  readonly state: SchedulerState;
  readonly ends: readonly LoanEnd[];
}

/** This function gives the amounts that a list of running jobs takes from the resources. */
function usedOf(running: readonly RunningJob[]): Amounts {
  return roomOf({}, running.map((run) => run.job)).used;
}

/** This function gives the room to lend less an amount of each resource, and not below 0. */
function lessOf(lendable: Amounts, amountOf: (key: string) => number): Amounts {
  return Object.fromEntries(Object.entries(lendable).map(([key, amount]) => [key, Math.max(0, amount - Math.max(0, amountOf(key)))]));
}

/**
 * This function gives the room to lend after the end of a run. The job that ended used an unknown part of its room, so
 * the room to lend falls by all the room that came back. The next measure of the host gives the true amounts.
 * A run with a loan is not in the measure, so its end does not change the room to lend.
 *
 * @param state - The state with the run.
 * @param ended - The run that ends.
 */
export function lendableAfterEnd(state: SchedulerState, ended: RunningJob): SchedulerState["lendable"] {
  if (state.lendable === undefined || ended.loan !== undefined) return state.lendable;
  const before = usedOf(state.running);
  const after = usedOf(state.running.filter((run) => run !== ended));
  return lessOf(state.lendable, (key) => (before[key] ?? 0) - (after[key] ?? 0));
}

/**
 * This function gives the room to lend after the start of jobs. A nested job uses a part of the room of its parent, so
 * the parent does not lend that part.
 *
 * @param lendable - The room to lend before the start.
 * @param before - The running jobs before the start.
 * @param started - The jobs that start.
 */
export function lendableAfterStart(lendable: Amounts, before: readonly RunningJob[], started: readonly RunningJob[]): Amounts {
  if (started.every(({ job }) => job.parent === undefined)) return lendable;
  const used = usedOf(before);
  const next = usedOf([...before, ...started]);
  const needs = (key: string): number => started.reduce((sum, { job }) => sum + (job.needs[key] ?? 0), 0);
  return lessOf(lendable, (key) => needs(key) - ((next[key] ?? 0) - (used[key] ?? 0)));
}

/**
 * This function takes the loans back that end at a time. It reads the loans in the order of the starts.
 *
 * - A loan ends early when the free amounts with the room to lend are below 0. Then the other running jobs use the room.
 * - A loan that is at its end returns when the free amounts are not below 0. The safe order must also stay with the job in its own room.
 *   Then the job runs on with no loan. During the loan, the job is not in the safe order, because the loan has an end.
 * - Each other loan at its end expires. An expired loan and an early loan stop the run of the job.
 * - A stopped job waits again, at the end of the list, with no `loanMs`. So a job gets one loan at most, and the count of the loans is finite.
 * - The function is pure. A state with no loan comes back with no change.
 *
 * @param state - The state before the tick.
 * @param now - The time of the tick, in milliseconds.
 * @param afterPicks - The count of the picks that the tick made before this call.
 */
export function takeLoansBack(state: SchedulerState, now: number, afterPicks: number = 0): LoansBack {
  if (state.running.every((run) => run.loan === undefined)) return { state, ends: [] };
  const capacity = capacityOf(state.resources);
  const ends: LoanEnd[] = [];
  const stopped: RunningJob[] = [];
  let running = state.running;
  for (const run of state.running) {
    const { job, loan } = run;
    if (loan === undefined) continue;
    const jobs = running.map((each) => each.job);
    const extras = extrasOf(running);
    const room = roomOf(capacity, jobs, extras);
    const reserve = reserveOf(room, job);
    /** This function tells if a borrowed resource is below 0, with more room of each resource. */
    const isShort = (more: Amounts): boolean => Object.keys(loan.amounts).some((key) => freeOf(room, key) + (reserve?.[key] ?? 0) + (more[key] ?? 0) < 0);
    const early = isShort(state.lendable ?? {});
    if (!early && now < loan.until) continue;
    const others = { ...extras, borrowers: new Set([...extras.borrowers].filter((id) => id !== job.id)) };
    const end = early ? "early" : isShort({}) || !keepsOrder(room, roomOf(capacity, jobs, others)) ? "expired" : "returned";
    ends.push({ tick: state.ticks, at: now, job: job.id, queue: job.queue, end, afterPicks });
    if (end === "returned") running = running.map((each) => (each === run ? { job, start: run.start } : each));
    else {
      running = running.filter((each) => each !== run);
      stopped.push(run);
    }
  }
  if (ends.length === 0) return { state, ends };
  if (stopped.length === 0) return { state: { ...state, running }, ends };
  const back = stopped.map(({ job: { loanMs: _, ...job } }): Job => ({ ...job, since: now }));
  const records = stopped.map(({ job, start }): EndedJob => ({ id: job.id, queue: job.queue, start, end: Math.max(start, now), done: false }));
  return { state: { ...state, running, waiting: [...state.waiting, ...back], ended: [...state.ended, ...records] }, ends };
}
