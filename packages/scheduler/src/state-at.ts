/**
 * The state of a plan at a time. A view that plays a plan forward draws this state at each time of its clock.
 *
 * The functions read only the times of the jobs. Thus a host can give a plan of `planPicks`, or rows of its own with the same times.
 */

/**
 * The places of a job, in their order.
 *
 * - `backlog`: the job waits for a dependency, or the plan does not start it.
 * - `queue`: the job can start, and it waits in its queue for a worker.
 * - `worker`: the job runs on its worker.
 * - `done`: the job is at its planned end or after it.
 */
export const JOB_PLACES = ["backlog", "queue", "worker", "done"] as const;

/** One place of a job in a plan. */
export type JobPlace = (typeof JOB_PLACES)[number];

/** The times of one job of a plan, in milliseconds. The times go forward: `since`, then `at`, then `end`. */
export interface JobTimes {
  readonly job: string;
  readonly queue: string;
  /** The id of the worker, or `null` when the plan has no workers. */
  readonly worker: string | null;
  /** The time from which the job can start. It is not before the end of the last dependency. */
  readonly since: number;
  /** The planned start. */
  readonly at: number;
  /** The planned end. */
  readonly end: number;
}

/** The parts of a plan that `stateAt` reads. A `Plan` of `planPicks` has these parts. */
export interface TimedPlan {
  /** The first time of the plan, in milliseconds. */
  readonly start: number;
  /** The jobs that run at the start. The default is no job. */
  readonly running?: readonly JobTimes[] | undefined;
  readonly picks: readonly JobTimes[];
  /** The jobs that the plan does not start. */
  readonly unplanned: readonly { readonly job: string }[];
}

/** The place of one job at a time. */
export interface PlacedJob {
  readonly job: string;
  readonly place: JobPlace;
  /** The queue of the job, or `null` for a job that the plan does not start. */
  readonly queue: string | null;
  /** The planned worker of the job at each time, also before its start, or `null`. */
  readonly worker: string | null;
}

/** The state of a plan at a time. Each job of the plan is in the state one time. */
export interface PlanState {
  /** The time of the state, in milliseconds. */
  readonly at: number;
  /** The jobs that run at the start, then the picks in their order, then the jobs that the plan does not start. */
  readonly jobs: readonly PlacedJob[];
  /** The count of the jobs in each place. */
  readonly counts: Readonly<Record<JobPlace, number>>;
}

/** This function gives the place of a job at a time. A job is in its next place at the first instant of that place. */
export function placeAt(times: Pick<JobTimes, "since" | "at" | "end">, at: number): JobPlace {
  if (at >= times.end) return "done";
  if (at >= times.at) return "worker";
  return at >= times.since ? "queue" : "backlog";
}

/**
 * This function gives the state of a plan at a time: the place of each job, and the count of the jobs in each place.
 *
 * - Each job is in exactly one place at each time, and its places go in the order of `JOB_PLACES`.
 * - A job that the plan does not start stays in the backlog. It has no end in the plan, so it stays there at each time.
 * - The function is total over the finite times. Before the start of the plan, each job is in the backlog until its `since`.
 * - A plan has no picks after its horizon. After that time, the state shows only the ends of the jobs that run.
 * - A job that runs at the start is on its worker from its own start, also before the start of the plan.
 * - The function is pure. The same plan and time give the same state.
 *
 * @param plan - The plan, for example the value of `planPicks`.
 * @param at - The time, in milliseconds. A time before the start or after the horizon is fine.
 * @throws RangeError when the time is not a finite number, when a job is in the plan two times, or when times do not go forward
 */
export function stateAt(plan: TimedPlan, at: number): PlanState {
  if (!Number.isFinite(at)) throw new RangeError("The time of the state is not a finite number.");
  const counts: Record<JobPlace, number> = { backlog: 0, queue: 0, worker: 0, done: 0 };
  const seen = new Set<string>();
  const jobs: PlacedJob[] = [];
  const put = (job: string, place: JobPlace, queue: string | null, worker: string | null): void => {
    if (seen.has(job)) throw new RangeError(`The plan has the job ${job} two times.`);
    seen.add(job);
    counts[place] += 1;
    jobs.push({ job, place, queue, worker });
  };
  for (const times of [...(plan.running ?? []), ...plan.picks]) {
    if (!(times.since <= times.at && times.at <= times.end)) throw new RangeError(`The times of the job ${times.job} do not go forward.`);
    put(times.job, placeAt(times, at), times.queue, times.worker);
  }
  for (const { job } of plan.unplanned) put(job, "backlog", null, null);
  return { at, jobs, counts };
}
