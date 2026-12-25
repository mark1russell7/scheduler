/**
 * The gates of the bench of the changed inputs. They are pure functions of the records of a CI job.
 *
 * - The gate of the gain reads 445 jobs, as in a live queue. The shared read takes at most one fifth of the time of the release 0.2.1.
 *   The two answers of each pair must be the same.
 * - The gate of the growth law has two spans, `GROWTH_LAW`: from 100 to 10000 jobs, and from 1000 to 10000 jobs.
 *
 * The limits are fixed claims of the simulator, thus the gates need no records of earlier runs.
 */
import { growthVerdict, limitVerdict, type CaseRead, type PairedTime } from "@mark1russell7/rigor-bench";

/** The largest ratio of the time of the shared read over the time of the reference. The shared read is at least five times faster. */
export const GAIN_LIMIT = 0.2;

/** One span of the growth law: the largest growth of the time from one count of jobs to a larger one. */
export interface GrowthSpan {
  readonly from: number;
  readonly to: number;
  readonly most: number;
}

/**
 * The growth law of a read.
 *
 * - One hundred times more jobs take at most 40 times more time. This is a power of 0.8 of the count of the jobs.
 * - From 1000 to 10000 jobs, the time grows at most as the count of the jobs.
 * - The step from 100 to 1000 jobs has no limit of its own, because its growth can be above 10.
 *   At 100 jobs, all jobs ship before the horizon, and a run is short. At 1000 jobs, the backlog fills the horizon.
 */
export const GROWTH_LAW: readonly GrowthSpan[] = [
  { from: 100, to: 10_000, most: 40 },
  { from: 1000, to: 10_000, most: 10 },
];

/** The policies of the gate of the gain. The noise band of the gate needs 5 cases. */
export const GAIN_POLICIES = ["strict-priority", "multiqueue", "fifo", "fair-share", "drf"] as const;

/** The policies of the gate of the growth law. The first one reads one number of each job, and the two others read the tree of the queues. */
export const GROWTH_POLICIES = ["strict-priority", "multiqueue", "fair-share"] as const;

/** The counts of the jobs of the growth law. */
export const GROWTH_SIZES = [100, 1000, 10_000] as const;

/** One pair of the gain. The field `extra` of each child has its answer. */
export interface GainRecord extends PairedTime {
  readonly fields?: { readonly a: ChildAnswer; readonly b: ChildAnswer };
}

/** The part of a child line that the gate reads. */
interface ChildAnswer {
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** One time of the growth law. */
export interface GrowthRecord {
  readonly case: string;
  readonly round: number;
  readonly ms: number;
}

/** The records of one job of the bench. */
export interface ReadRecords {
  /** The pairs of the gain. Arm `a` is the reference, and arm `b` is the shared read. */
  readonly gain: readonly GainRecord[];
  /** The pairs of the reference with itself. */
  readonly aa: readonly PairedTime[];
  readonly growth: readonly GrowthRecord[];
}

/** The read of one gate. A `no read` is not a pass. */
export interface GateRead {
  readonly outcome: "pass" | "block" | "no read";
  readonly cases: readonly CaseRead[];
}

/** This function gives the id of a case: the count of the jobs and the policy. */
export function readCase(jobs: number, policy: string): string {
  return `${jobs}/${policy}`;
}

/**
 * This function gives the parts of the id of a case.
 *
 * @throws RangeError when the id does not have the form `<count of jobs>/<policy>`
 */
export function parseReadCase(id: string): { readonly jobs: number; readonly policy: string } {
  const match = /^(\d+)\/([a-z-]+)$/.exec(id);
  if (match === null) throw new RangeError(`The case ${id} does not have the form <count of jobs>/<policy>.`);
  return { jobs: Number(match[1]), policy: match[2] ?? "" };
}

/** This function gives the outcome of a gate from its cases. */
function gateOf(cases: readonly CaseRead[]): GateRead {
  const outcome = cases.some((item) => item.outcome === "beyond") ? "block" : cases.length > 0 && cases.every((item) => item.outcome === "within") ? "pass" : "no read";
  return { outcome, cases };
}

/** This function gives the outcome of the answers of one case: `beyond` when a pair has two answers, and `no read` when a child gave none. */
function answersOf(records: readonly GainRecord[]): CaseRead["outcome"] {
  const pairs = records.map(({ fields }) => [fields?.a.extra?.["answer"], fields?.b.extra?.["answer"]]);
  if (pairs.length === 0 || pairs.flat().some((answer) => typeof answer !== "string")) return "no read";
  return pairs.every(([a, b]) => a === b) ? "within" : "beyond";
}

/**
 * This function gives the read of the gain.
 *
 * - A case blocks when its ratio is above the limit, also after the noise of the A/A pairs.
 * - A case also blocks when the two ways give different answers.
 * - A policy with no record gives no read.
 *
 * @param records - The records of the job.
 * @param limit - The largest ratio.
 */
export function gainRead({ gain, aa }: Pick<ReadRecords, "gain" | "aa">, limit: number = GAIN_LIMIT): GateRead {
  const verdict = limitVerdict(gain, aa, { limit });
  const policies = GAIN_POLICIES.map((policy): CaseRead => {
    const own = verdict.cases.find((item) => parseReadCase(item.case).policy === policy);
    // The verdict of all cases is `cannot decide` with too few A/A cases. Then no case is a pass.
    const outcome = own === undefined || (verdict.outcome === "cannot decide" && own.outcome === "within" && verdict.cases.every((item) => item.outcome === "within")) ? "no read" : own.outcome;
    return { case: `gain ${policy}`, outcome };
  });
  const answers = GAIN_POLICIES.map((policy): CaseRead => ({ case: `answers ${policy}`, outcome: answersOf(gain.filter((record) => parseReadCase(record.case).policy === policy)) }));
  return gateOf([...policies, ...answers]);
}

/**
 * This function gives the read of the growth law. Each round is one growth of each step, because one computer gives all the sizes of a round.
 *
 * - A policy blocks when its time grows more than the limit of a span.
 * - A policy without a time at the two ends of a span gives no read of that span.
 *
 * @param records - The times of the job.
 * @param law - The spans of the law.
 */
export function growthRead(records: readonly GrowthRecord[], law: readonly GrowthSpan[] = GROWTH_LAW): GateRead {
  const times = records.map((record) => ({ ...parseReadCase(record.case), record }));
  return gateOf(
    GROWTH_POLICIES.flatMap((policy) =>
      law.map(({ from, to, most }): CaseRead => {
        const name = `growth ${policy} ${from} to ${to}`;
        const own = times.filter((item) => item.policy === policy && (item.jobs === from || item.jobs === to));
        if (new Set(own.map((item) => item.jobs)).size < 2) return { case: name, outcome: "no read" };
        const { outcome } = growthVerdict(own.map(({ jobs, record }) => ({ job: String(record.round), size: jobs, value: record.ms })), { maxGrowth: most, per: to / from });
        return { case: name, outcome: outcome === "beyond" || outcome === "within" ? outcome : "no read" };
      }),
    ),
  );
}
