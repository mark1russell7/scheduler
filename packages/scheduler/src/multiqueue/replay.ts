/**
 * The replay of a pick history: the picks that the multiqueue gives at the times of real picks.
 *
 * - Each start of the history is one worker that took one job. The replay gives that worker one pick of the policy at the same time.
 * - Each job has its own run length. The runs give the claims, and the ended runs give the served picks.
 * - The last known repository of a worker is its warm repository.
 *
 * The replay measures the order of the picks. A pick does not end a job earlier, and it does not open a job that depends on it.
 */
import { shareOrder, shareProblems, type OverdueRule, type PickTier, type QueueShare, type ShareEntry } from "./kernel.ts";

/** One time in which a job is open: a worker can take it. */
export interface OpenWindow {
  /** The first time of the window, in milliseconds. */
  readonly from: number;
  /** The end of the window, in milliseconds. The job is not open at this time. The value `null` is a window with no end. */
  readonly until: number | null;
  /** The time from which the job waits, in milliseconds. */
  readonly since: number;
}

/** One job of a pick history. */
export interface HistoryJob {
  /** The id of the job. Two jobs do not have the same id. */
  readonly ref: string;
  /** The id of the queue of the job. A job of an unknown queue gets no pick. */
  readonly queue: string;
  /** The priority of the job. The value 0 comes first. */
  readonly priority: number;
  /** The repository of the job, or `null`. */
  readonly repo: string | null;
  /** The times in which a worker can take the job. The first window that holds a time gives the wait at that time. */
  readonly open: readonly OpenWindow[];
  /** The length of the run of the job, in milliseconds. */
  readonly runMs: number;
}

/** One start of a pick history: a worker that took a job. */
export interface HistoryStart {
  /** The time of the start, in milliseconds. */
  readonly at: number;
  /** The id of the worker. */
  readonly worker: string;
}

/** One run that goes on when the history starts. It is a claim of its queue until its end, and it is not a served pick. */
export interface HistoryRun {
  readonly queue: string;
  /** The end of the run, in milliseconds. */
  readonly end: number;
}

/** The input of the replay of a pick history. */
export interface MultiqueueReplayInput {
  readonly queues: readonly QueueShare[];
  /** The queue that gets each unused share, or `null`. */
  readonly spill: string | null;
  /** The jobs of the history. The order of the list decides the last tie. */
  readonly jobs: readonly HistoryJob[];
  /** The starts of the history, in the order of their times. */
  readonly starts: readonly HistoryStart[];
  /** The runs that go on when the history starts. The jobs of these runs are not in `jobs`. */
  readonly running?: readonly HistoryRun[] | undefined;
  /** The wait, in milliseconds, that adds one full worker to the score of a queue. The value 0 stops the aging. */
  readonly agingMs: number;
  /** The window of the service, in milliseconds. A pick that ended in the window counts in the load of its queue. */
  readonly servedMs: number;
  /** The tiers of the overdue rule. One tier is a list of one tier. With no tier, no job is overdue. */
  readonly overdue?: OverdueRule | readonly OverdueRule[] | undefined;
}

/** One pick of the replay. */
export interface ReplayedPick {
  /** The place of the start in the history, from 0. */
  readonly start: number;
  /** The time of the pick, in milliseconds. */
  readonly at: number;
  readonly worker: string;
  /** The id of the job. */
  readonly ref: string;
  readonly queue: string;
  /** The wait of the job at the pick, in milliseconds. */
  readonly waitMs: number;
  /** The rule that gave the pick. */
  readonly tier: PickTier;
  /** This value is `true` when the job has another repository than the last known repository of the worker. */
  readonly switched: boolean;
}

/** The result of the replay of a pick history. */
export interface MultiqueueReplay {
  /** The picks, in the order of the starts. */
  readonly picks: readonly ReplayedPick[];
  /** The places of the starts with no pick, from 0. No job of a known queue was open at these starts. */
  readonly idle: readonly number[];
}

/** One run of the replay. */
interface Run extends HistoryRun {
  /** This value is `true` for a pick of the replay. A run from before the history is not a served pick. */
  readonly picked: boolean;
}

/** One candidate of a start. */
interface Entry extends ShareEntry {
  readonly job: HistoryJob;
}

/** This function gives the problems of a history. An empty list tells that the history is good. */
function historyProblems({ jobs, starts, running = [], servedMs }: MultiqueueReplayInput): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const { ref, runMs } of jobs) {
    if (seen.has(ref)) problems.push(`The job ${ref} is in the list two times.`);
    seen.add(ref);
    if (!(runMs >= 0)) problems.push(`The job ${ref} needs a run length of 0 or more.`);
  }
  starts.forEach(({ at }, index) => {
    const before = starts[index - 1]?.at ?? at;
    if (!Number.isFinite(at)) problems.push(`The start ${index} needs a time.`);
    else if (at < before) problems.push(`The start ${index} is before the start ${index - 1}.`);
  });
  if (running.some(({ end }) => Number.isNaN(end))) problems.push("A run that goes on needs an end.");
  if (!(servedMs >= 0)) problems.push("The window of the service needs a length of 0 or more.");
  return problems;
}

/** This function gives the count of the runs of each queue. The record has no prototype, so a queue can have each id. */
function countOf(runs: readonly Run[]): Record<string, number> {
  const counts = Object.create(null) as Record<string, number>;
  for (const { queue } of runs) counts[queue] = (counts[queue] ?? 0) + 1;
  return counts;
}

/** This function gives the candidates at a time: each job with a window that holds the time. */
function candidatesAt(jobs: Iterable<HistoryJob>, at: number): Entry[] {
  const entries: Entry[] = [];
  for (const job of jobs) {
    const window = job.open.find(({ from, until }) => from <= at && (until === null || at < until));
    if (window !== undefined) entries.push({ queue: job.queue, priority: job.priority, affinity: job.repo, since: window.since, job });
  }
  return entries;
}

/**
 * This function replays a pick history with the multiqueue: one pick of the policy for each start.
 *
 * - A job gets one pick at most. It is a candidate while one of its windows holds the time of the start.
 * - A run that ends at the time of a start is not a claim of that start. It is a served pick.
 *
 * @param input - The queues, the jobs, the starts and the params of the policy.
 * @returns The picks, and the starts with no pick.
 * @throws RangeError when the queues or the history have a problem.
 */
export function multiqueueReplay(input: MultiqueueReplayInput): MultiqueueReplay {
  const problems = [...shareProblems(input.queues, input.spill), ...historyProblems(input)];
  if (problems.length > 0) throw new RangeError(problems.join(" "));
  const { queues, spill, agingMs, servedMs, overdue } = input;
  const picks: ReplayedPick[] = [];
  const idle: number[] = [];
  const waiting = new Map(input.jobs.map((job) => [job.ref, job]));
  const lastRepo = new Map<string, string>();
  let live: Run[] = (input.running ?? []).map(({ queue, end }) => ({ queue, end, picked: false }));
  let served: Run[] = [];
  input.starts.forEach(({ at, worker }, start) => {
    served = [...served, ...live.filter(({ picked, end }) => picked && end <= at)].filter(({ end }) => end > at - servedMs);
    live = live.filter(({ end }) => end > at);
    const last = lastRepo.get(worker);
    const [pick] = shareOrder(
      {
        queues,
        spill,
        entries: candidatesAt(waiting.values(), at),
        running: countOf(live),
        served: countOf(served),
        warm: last === undefined ? [] : [last],
        now: at,
        agingMs,
        overdue,
      },
      1,
    );
    if (pick === undefined) {
      idle.push(start);
      return;
    }
    const { job, since } = pick.entry;
    waiting.delete(job.ref);
    live.push({ queue: job.queue, end: at + job.runMs, picked: true });
    const switched = last !== undefined && job.repo !== null && job.repo !== last;
    picks.push({ start, at, worker, ref: job.ref, queue: job.queue, waitMs: at - since, tier: pick.tier, switched });
    if (job.repo !== null) lastRepo.set(worker, job.repo);
  });
  return { picks, idle };
}
