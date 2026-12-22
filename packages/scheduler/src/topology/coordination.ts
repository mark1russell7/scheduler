/**
 * The coordination cost of sessions on one repository: the merge-ups of a pull request, the pair law, and the CI money of a pull request.
 *
 * - A merge-up is a merge of the main branch into the branch of a pull request.
 * - The merge-ups of a pull request grow with the concurrent pull requests that share a file with it.
 * - The tokens and the CI dollars are two units. The model does not add them.
 */

/** The law of the merge-ups of a pull request: `m = b0 + b1·s`, with `s = p·c` the concurrent pull requests that share a file. */
export interface MergeLaw {
  /** The merge-ups of a pull request with no sharing pull request `b0`, 0 or more. */
  readonly base: number;
  /** The merge-ups that each sharing pull request adds `b1`, 0 or more. */
  readonly perSharing: number;
  /** The chance that two concurrent pull requests share a file `p`, from 0 to 1. */
  readonly overlap: number;
}

/** The pull requests of one session. */
export interface PrLoad {
  /** The pull requests that one session opens in an hour `λ_s`, above 0. */
  readonly prsPerHour: number;
  /** The mean time that a pull request stays open `W̄_open`, in hours, 0 or more. */
  readonly openHours: number;
}

/** The cost of one merge-up `K_mu`: a pair of CI dollars and tokens. */
export interface MergeUpCost {
  readonly dollars: number;
  readonly tokens: number;
}

/** The CI runs of a pull request. */
export interface CiRunTerms {
  /** The first runs of a pull request `k_0`, before each merge-up. */
  readonly firstRuns: number;
  /** The minutes of one run `u_run`. */
  readonly runMinutes: number;
  /** The CI dollars of one minute `d_min`. */
  readonly dollarsPerMinute: number;
}

/** This function throws a `RangeError` when a law or a load is not good. */
function checkLaw(law: MergeLaw, load?: PrLoad): void {
  const good = (value: number): boolean => Number.isFinite(value) && value >= 0;
  if (!good(law.base) || !good(law.perSharing)) throw new RangeError("The merge law needs finite terms of 0 or more.");
  if (!(good(law.overlap) && law.overlap <= 1)) throw new RangeError("The overlap of the merge law needs a number from 0 to 1.");
  if (load === undefined) return;
  if (!(Number.isFinite(load.prsPerHour) && load.prsPerHour > 0)) throw new RangeError("The pull requests of a session need a finite rate above 0.");
  if (!good(load.openHours)) throw new RangeError("The open time of a pull request needs a finite number of hours of 0 or more.");
}

/** This function gives the merge-ups of a pull request with `sharing` concurrent pull requests that share a file: `b0 + b1·s`. */
export function mergeUps(sharing: number, law: MergeLaw): number {
  checkLaw(law);
  return law.base + law.perSharing * sharing;
}

/** This function gives the pull requests that one other session keeps open in the window of one pull request: `c_s = 2·λ_s·W̄_open`. */
export function sessionConcurrency(load: PrLoad): number {
  return 2 * load.prsPerHour * load.openHours;
}

/**
 * This function gives the merge-ups an hour between the sessions on one repository, by the pair law:
 * `M_x = b1·p·λ_s·c_s·k(k − 1)`. The count grows with `k(k − 1)`, two times the count of the pairs.
 */
export function pairMergeUpsPerHour(sessions: number, law: MergeLaw, load: PrLoad): number {
  checkLaw(law, load);
  return law.perSharing * law.overlap * load.prsPerHour * sessionConcurrency(load) * sessions * (sessions - 1);
}

/** This function gives the cost of each pair of sessions on one repository in an hour: `K_pair = 2·b1·p·λ_s·c_s·K_mu`, in dollars and in tokens. */
export function pairCost(law: MergeLaw, load: PrLoad, cost: MergeUpCost): MergeUpCost {
  const each = 2 * law.perSharing * law.overlap * load.prsPerHour * sessionConcurrency(load);
  return { dollars: each * cost.dollars, tokens: each * cost.tokens };
}

/** The most pull requests of one count of `countPairMergeUps`. */
const MOST_PRS = 20_000;

/**
 * This function counts the merge-ups an hour between `sessions` sessions on one repository, one pull request at a time.
 * It is the simulator of the pair law, with no variance.
 *
 * - Each session opens a pull request each `1 / λ_s` hours. Session `j` starts at `j / (k·λ_s)`, so the sessions do not open at the same time.
 * - The time is a circle of `hours` hours, so the count has no edge.
 * - Two pull requests are concurrent when their open times are less than `W̄_open` apart.
 * - Each concurrent pull request of another session shares a file with the chance `p`. With no variance, it adds `p` sharing pull requests.
 * - Each sharing pull request adds `b1` merge-ups.
 *
 * @throws RangeError when the count needs more than 20,000 pull requests
 */
export function countPairMergeUps(sessions: number, law: MergeLaw, load: PrLoad, hours: number): number {
  checkLaw(law, load);
  if (!(Number.isInteger(sessions) && sessions >= 1)) throw new RangeError("The count of the sessions needs a whole number of 1 or more.");
  if (!(Number.isFinite(hours) && hours > 0)) throw new RangeError("The hours of the count need a finite number above 0.");
  const each = Math.floor(hours * load.prsPerHour + 1e-9);
  if (each * sessions > MOST_PRS) throw new RangeError(`The count needs ${String(each * sessions)} pull requests, and the most is ${String(MOST_PRS)}.`);
  const opens = Array.from({ length: sessions }, (_, session) => Array.from({ length: each }, (_, index) => (session / (sessions * load.prsPerHour) + index / load.prsPerHour) % hours));
  let sharing = 0;
  for (let session = 0; session < sessions; session += 1) {
    for (const open of opens[session] ?? []) {
      for (let other = 0; other < sessions; other += 1) {
        if (other === session) continue;
        for (const time of opens[other] ?? []) {
          const apart = Math.abs(open - time) % hours;
          if (Math.min(apart, hours - apart) < load.openHours) sharing += law.overlap;
        }
      }
    }
  }
  return (law.perSharing * sharing) / hours;
}

/** This function gives the CI dollars of one pull request: `D_PR = (k_0 + m)·u_run·d_min`. Each merge-up push starts one more run. */
export function prCiDollars(mergeUpCount: number, runs: CiRunTerms): number {
  return (runs.firstRuns + mergeUpCount) * runs.runMinutes * runs.dollarsPerMinute;
}
