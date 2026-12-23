/**
 * The limits of the live workers at one moment: `N = min(N_demand, N_pool, N_ci, N_starts, N_mem)`, each in workers.
 *
 * - The demand is the work in progress that the policy wants, over the work in progress of one session.
 * - The plan pool, the CI money of a day, the process starts and the memory each give a count of workers.
 * - A limit with no terms is not a limit. The demand is always a limit.
 */

/** The names of the limits, in the order of the minimum. A tie goes to the first name. */
export const LIMIT_NAMES = ["demand", "pool", "ci", "starts", "memory"] as const;

/** The name of a limit. */
export type LimitName = (typeof LIMIT_NAMES)[number];

/** The terms of the plan pool. */
export interface PoolTerms {
  /** The pool of one week `B`, in the unit of the pool. */
  readonly week: number;
  /** The cost of one worker-hour in the unit of the pool `p_w`, above 0. */
  readonly workerHour: number;
  /** The five-hour window `B_5h,a` of each account and the share `s_a` of the workers on it. A burst can reach a window before the week. */
  readonly accounts?: readonly { readonly window: number; readonly share: number }[] | undefined;
}

/**
 * The CI money of a day. The CI dollars of `k` workers are `spend(k) = D_fix + k·(D_sc / W)·(1 − x + x·(k − 1) / (W − 1))`.
 */
export interface CiBudget {
  /** The CI target of a day `D_day`, in dollars. */
  readonly day: number;
  /** The CI dollars of a day that do not scale with the workers `D_fix`. */
  readonly fixed: number;
  /** The CI dollars of a day of the measured workers that scale with the workers `D_sc`. */
  readonly scaled: number;
  /** The count of the workers that made the measured spend `W`, above 0. */
  readonly workers: number;
  /** The share of the CI runs that come from pairs of sessions on one repository `x`, from 0 to 1. It needs `W` above 1 when it is above 0. */
  readonly pairShare: number;
}

/** The terms of the process starts. */
export interface StartTerms {
  /** The cap of the starts a minute, for example a margin below a hard cap. */
  readonly cap: number;
  /** The starts a minute of the processes that are not sessions `σ_base`. */
  readonly base: number;
  /** The starts a minute of one live session `σ_s`, above 0. */
  readonly perSession: number;
}

/** The terms of the memory. */
export interface MemoryTerms {
  /** The count of the live sessions `N_live`. Their memory is in use, so it is not in the free memory. */
  readonly live: number;
  /** The free memory `A`, in MB. */
  readonly free: number;
  /** The floor of the free memory, in MB. */
  readonly floor: number;
  /** The peak memory of one session `M_s,peak`, in MB, above 0. */
  readonly perSession: number;
}

/** The terms of the limits. */
export interface LimitTerms {
  readonly pool?: PoolTerms | undefined;
  readonly ci?: CiBudget | undefined;
  readonly starts?: StartTerms | undefined;
  readonly memory?: MemoryTerms | undefined;
  /** The count of the sessions that are not workers `N_nw`. The starts and the memory count sessions of each kind, so they subtract them. */
  readonly nonWorkers: number;
}

/** The count of the workers of each limit, and the minimum. A limit with no terms is `null`. */
export interface WorkerLimits {
  readonly demand: number;
  readonly pool: number | null;
  readonly ci: number | null;
  readonly starts: number | null;
  readonly memory: number | null;
  /** The minimum of the limits, 0 or more. */
  readonly workers: number;
  /** The limit that gives the minimum. */
  readonly first: LimitName;
}

/** This function throws a `RangeError` when a value is not a finite number of 0 or more. */
function need(value: number, name: string, above = false): void {
  if (!Number.isFinite(value) || value < 0 || (above && value === 0)) throw new RangeError(`The ${name} needs a finite number ${above ? "above 0" : "of 0 or more"}.`);
}

/** This function gives the CI dollars of a day of `k` workers. */
export function ciSpend(workers: number, budget: CiBudget): number {
  need(budget.workers, "count of the measured workers", true);
  const each = budget.scaled / budget.workers;
  const pairs = budget.pairShare === 0 ? 0 : (budget.pairShare * (workers - 1)) / (budget.workers - 1);
  return budget.fixed + workers * each * (1 - budget.pairShare + pairs);
}

/**
 * This function gives `N_ci`: the count of workers `k` at which `spend(k)` is the CI target of a day. The count can have a fraction.
 * With no money above the fixed part, the count is 0.
 */
export function ciWorkers(budget: CiBudget): number {
  for (const [value, name] of [
    [budget.day, "CI target of a day"],
    [budget.fixed, "fixed CI dollars"],
    [budget.scaled, "scaled CI dollars"],
  ] as const)
    need(value, name);
  need(budget.workers, "count of the measured workers", true);
  if (!(Number.isFinite(budget.pairShare) && budget.pairShare >= 0 && budget.pairShare <= 1)) throw new RangeError("The pair share of the CI runs needs a number from 0 to 1.");
  if (budget.pairShare > 0 && budget.workers <= 1) throw new RangeError("A pair share above 0 needs more than one measured worker.");
  const room = budget.day - budget.fixed;
  if (room <= 0 || budget.scaled === 0) return room <= 0 ? 0 : Number.POSITIVE_INFINITY;
  const each = budget.scaled / budget.workers;
  const x = budget.pairShare;
  // spend(k) − D_fix = a·k² + b·k with a = each·x / (W − 1) and b = each·(1 − x) − a.
  const a = x === 0 ? 0 : (each * x) / (budget.workers - 1);
  const b = each * (1 - x) - a;
  // This form of the positive root does not divide by a, so a small pair share gives no loss of digits.
  return (2 * room) / (b + Math.sqrt(b * b + 4 * a * room));
}

/** This function gives `N_pool = min(B / (168 h·p_w), min over accounts of B_5h,a / (5 h·p_w·s_a))`. */
export function poolWorkers(pool: PoolTerms): number {
  need(pool.week, "pool of a week");
  need(pool.workerHour, "cost of a worker-hour", true);
  let workers = pool.week / (168 * pool.workerHour);
  for (const account of pool.accounts ?? []) {
    need(account.window, "five-hour window of an account");
    need(account.share, "share of the workers on an account");
    if (account.share > 0) workers = Math.min(workers, account.window / (5 * pool.workerHour * account.share));
  }
  return workers;
}

/** This function gives `N_starts = floor((cap − σ_base) / σ_s) − N_nw`. */
export function startsWorkers(starts: StartTerms, nonWorkers: number): number {
  need(starts.cap, "cap of the starts");
  need(starts.base, "base starts");
  need(starts.perSession, "starts of a session", true);
  return Math.floor((starts.cap - starts.base) / starts.perSession) - nonWorkers;
}

/** This function gives `N_mem = N_live + floor((A − floor) / M_s,peak) − N_nw`. */
export function memoryWorkers(memory: MemoryTerms, nonWorkers: number): number {
  need(memory.live, "count of the live sessions");
  need(memory.free, "free memory");
  need(memory.floor, "floor of the memory");
  need(memory.perSession, "memory of a session", true);
  return memory.live + Math.floor((memory.free - memory.floor) / memory.perSession) - nonWorkers;
}

/**
 * This function gives the count of the workers of each limit and the minimum `N(t)`.
 *
 * @param wip - The items that the policy wants in progress.
 * @param wipPerSession - The most items in progress in one session, 1 or more.
 */
export function workerLimits(wip: number, wipPerSession: number, limits: LimitTerms): WorkerLimits {
  need(wip, "work in progress");
  need(wipPerSession, "work in progress of a session", true);
  need(limits.nonWorkers, "count of the sessions that are not workers");
  const counts: Record<LimitName, number | null> = {
    demand: Math.ceil(wip / wipPerSession),
    pool: limits.pool === undefined ? null : poolWorkers(limits.pool),
    ci: limits.ci === undefined ? null : ciWorkers(limits.ci),
    starts: limits.starts === undefined ? null : startsWorkers(limits.starts, limits.nonWorkers),
    memory: limits.memory === undefined ? null : memoryWorkers(limits.memory, limits.nonWorkers),
  };
  let first: LimitName = "demand";
  let least = counts.demand ?? 0;
  for (const name of LIMIT_NAMES) {
    const count = counts[name];
    if (count !== null && count < least) {
      least = count;
      first = name;
    }
  }
  return { demand: counts.demand ?? 0, pool: counts.pool, ci: counts.ci, starts: counts.starts, memory: counts.memory, workers: Math.max(0, least), first };
}
