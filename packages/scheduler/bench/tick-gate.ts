/**
 * The read of the speed gate of the tick and the replay. It is a pure function of the records of the CI jobs.
 *
 * Each job times each case of the tick with `freshRun` of `@mark1russell7/rigor-bench`. The arm `base` has the engine
 * of main, and the arm `head` has the engine of the branch. A case is a count of ready jobs and a policy, for
 * example `1000/fifo`. The gate compares the ratio `head / base` of each case with the limit of its count of ready jobs.
 *
 * The replays are one more group of cases, for example `replay/lease-log`. This group has one limit, as each count of ready jobs.
 */
import { caseRatios, pooledLimitVerdict, runLimit, type CaseRead, type JobRecords, type RunLimit } from "@mark1russell7/rigor-bench";

/** The fewest jobs that give a limit: the limit of a gate comes from 5 or more CI runs. */
export const MIN_LIMIT_JOBS = 5;

/** The name of the group of the replays. It has the place of a count of ready jobs. */
export const REPLAY_RUNG = "replay";

/** The limits of the gate, by the count of ready jobs or the group of the replays. Each limit is a ratio of times, `head` over `base`. */
export type RungLimits = Readonly<Record<string, number>>;

/** The read of one count of ready jobs, or of the group of the replays. */
export interface RungRead {
  /** The count of ready jobs, or `replay`. */
  readonly rung: string;
  /** The worst ratio of the cases in each job. */
  readonly values: readonly number[];
  /** The limit that these jobs give: the worst value plus the spread. It is `undefined` with fewer than 5 jobs. */
  readonly derived: RunLimit | undefined;
  /** The limit of the gate, or `undefined` when the gate has no limit for this count. */
  readonly limit: number | undefined;
  /** The outcome of each case of this count. */
  readonly cases: readonly CaseRead[];
}

/** The outcome of the gate. A `no read` is not a pass. */
export type TickOutcome = "pass" | "block" | "no read";

/** The read of the gate. */
export interface TickRead {
  readonly outcome: TickOutcome;
  readonly rungs: readonly RungRead[];
}

/** This function gives the id of the case of a count of ready jobs and a policy, or of the group `replay` and a replay. */
export function caseId(rung: number | typeof REPLAY_RUNG, name: string): string {
  return `${rung}/${name}`;
}

/**
 * This function gives the two parts of the id of a case: the count of ready jobs or `replay`, and the policy or the replay.
 *
 * @throws RangeError when the id does not have the form `<count>/<policy>` or `replay/<replay>`
 */
export function parseCase(id: string): { readonly rung: string; readonly name: string } {
  const match = /^(\d+|replay)\/([a-z-]+)$/.exec(id);
  if (match === null) throw new RangeError(`The case ${id} does not have the form <count>/<policy> or replay/<replay>.`);
  return { rung: match[1] ?? "", name: match[2] ?? "" };
}

/** This function gives the place of a group in the read: the counts of ready jobs go up, and the replays come last. */
function placeOf(rung: string): number {
  return rung === REPLAY_RUNG ? Number.MAX_VALUE : Number(rung);
}

/** This function gives the job with only the records of one count of ready jobs. */
function rungJob(job: JobRecords, rung: string): JobRecords {
  const own = (record: { readonly case: string }): boolean => record.case.startsWith(`${rung}/`);
  return { job: job.job, candidate: job.candidate.filter(own), aa: job.aa.filter(own) };
}

/**
 * This function gives the read of the gate over the jobs.
 *
 * - A count of ready jobs blocks when a case is above its limit, also after the noise of the A/A arm.
 * - A count with no limit, or with a case that the records cannot decide, gives no read.
 * - A gate with no records gives no read.
 *
 * @param jobs - The records of each CI job.
 * @param limits - The limit of each count of ready jobs. An empty record gives only the derived limits.
 */
export function tickRead(jobs: readonly JobRecords[], limits: RungLimits): TickRead {
  const names = [...new Set(jobs.flatMap((job) => job.candidate.map((record) => parseCase(record.case).rung)))].sort((a, b) => placeOf(a) - placeOf(b));
  const rungs = names.map((rung): RungRead => {
    const own = jobs.map((job) => rungJob(job, rung)).filter((job) => job.candidate.length > 0);
    const values = own.map((job) => Math.max(...caseRatios(job.candidate).map((item) => item.ratio)));
    const derived = values.length >= MIN_LIMIT_JOBS ? runLimit(values, { digits: 2 }) : undefined;
    const limit = limits[rung];
    if (limit === undefined) {
      const cases = [...new Set(own.flatMap((job) => job.candidate.map((record) => record.case)))].map((name): CaseRead => ({ case: name, outcome: "no read" }));
      return { rung, values, derived, limit, cases };
    }
    const verdict = pooledLimitVerdict(own, { limit });
    const cases = verdict.pooled.cases.map((item): CaseRead => ({ case: item.case, outcome: item.outcome }));
    // A job that decides the opposite of the pool is not a pass, also when each pooled case is in the limit.
    if (verdict.outcome === "cannot decide" && cases.every((item) => item.outcome === "within")) cases.push({ case: `${rung}: ${verdict.opposed.join(", ")}`, outcome: "no read" });
    return { rung, values, derived, limit, cases };
  });
  const all = rungs.flatMap((rung) => rung.cases);
  const outcome: TickOutcome = all.some((item) => item.outcome === "beyond") ? "block" : all.length > 0 && all.every((item) => item.outcome === "within") ? "pass" : "no read";
  return { outcome, rungs };
}
