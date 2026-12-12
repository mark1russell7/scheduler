/**
 * The seeded inputs of the golden record of the forward run. Each input comes from a seed, so the record keeps only
 * the picks and a hash of each input. The data are synthetic.
 */
import { canonicalJson, fnv1a32, random } from "@mark1russell7/rigor-generators";
import type { ForwardInput } from "../src/forward.ts";
import type { EndedJob, Job, RunningJob } from "../src/model.ts";

/** The seed of the inputs. A new seed needs a new record. */
export const FORWARD_SEED = 20_261_212;

/** The count of the inputs. */
export const FORWARD_CASES = 120;

/** The milliseconds of one hour: the unit of the sizes of the record. */
export const HOUR = 3_600_000;

/** The sizes of the jobs of the record, in hours: the medians of four classes of size. */
export const SIZE_CLASSES = [0.9, 1.8, 4.3, 8.6] as const;

// A fixed time, so that no input reads the clock.
const START = Date.parse("2099-01-05T12:00:00Z");
const MINUTE = 60_000;
const QUEUES = ["a", "b", "c", "d", "e"];
const KEYS = ["key/one", "key/two", "key/three"];

/** The record of one pick: the job, the lane, the start, the end, and the target, the load and the aging of the queue. */
export type PickRecord = readonly [job: string, lane: string | null, start: number, end: number, target: number, load: number, aging: number];

/** The record of one job that does not start: the job, the kind of the reason and the jobs of the reason. */
export type UnplannedRecord = readonly [job: string, kind: string, jobs: readonly string[]];

/** The record of one input: the hash of the input, the picks and the jobs that do not start. */
export interface ForwardRecord {
  readonly input: string;
  readonly picks: readonly PickRecord[];
  readonly unplanned: readonly UnplannedRecord[];
}

/** This function gives the input with the number `index`. */
export function forwardCase(index: number): ForwardInput {
  const r = random(FORWARD_SEED).fork(`case ${index}`);
  const ids = QUEUES.slice(0, r.int(1, 5));
  const queues = ids.map((id) => ({ id, share: r.pick([1, 1, 2, 3, 0.5]) }));
  const spill = r.chance(0.4) ? r.pick(ids) : null;
  const laneCount = r.int(1, 4);
  const job = (id: string, needs: Readonly<Record<string, number>>, deps: readonly string[]): Job => ({
    id,
    queue: r.pick(ids),
    size: r.pick(SIZE_CLASSES),
    needs,
    deps,
    priority: r.int(0, 3),
    affinity: r.chance(0.5) ? r.pick(KEYS) : null,
    since: START - r.int(0, 72) * HOUR - r.int(0, 3) * 7 * MINUTE,
  });
  const outside: Record<string, number> = {};
  for (let i = r.int(0, 2); i > 0; i -= 1) outside[`outside/${i}`] = START + r.int(1, 48) * 15 * MINUTE;
  const running: RunningJob[] = Array.from({ length: r.int(0, 4) }, (_, i) => ({ job: job(`run/${i}`, {}, []), start: START - r.int(0, 8) * HOUR }));
  const ends = Object.fromEntries(running.map((run) => [run.job.id, START + r.int(1, 40) * 15 * MINUTE]));
  // A dependency is an earlier waiting job, a running job, a job outside the state, or a job that the run does not know.
  const pool = [...running.map((run) => run.job.id), ...Object.keys(outside), "gone/0"];
  const waiting: Job[] = [];
  for (let i = 0, count = r.pick([0, 1, 4, 10, 20, 30]); i < count; i += 1) {
    const deps = r.chance(0.3) ? [...new Set(Array.from({ length: r.int(1, 2) }, () => r.pick(pool)))] : [];
    const next = job(`job/${i}`, { lanes: 1 }, deps);
    waiting.push(next);
    pool.push(next.id);
  }
  const ended: EndedJob[] = Array.from({ length: r.int(0, 6) }, (_, i) => {
    const end = START - r.int(0, 36) * HOUR;
    return { id: `served/${i}`, queue: r.pick(ids), start: end, end, done: true };
  });
  const overdue = r.chance(0.4) ? { overdue: true, overdueAfterMs: r.pick([24, 48]) * HOUR, overdueMaxPriority: r.int(0, 2) } : {};
  return {
    state: { resources: [{ id: "lanes", capacity: laneCount }], tree: { queues, spill }, waiting, running, ended, warm: [], seed: 0, ticks: 0 },
    policy: { kind: "multiqueue", params: { agingMs: r.pick([0, 6, 24]) * HOUR, servedWindowMs: r.pick([0, 12, 24]) * HOUR, ...overdue } },
    start: START,
    horizonMs: r.pick([1, 3, 10]) * 24 * HOUR,
    unitMs: HOUR,
    lanes: { resource: "lanes", lanes: Array.from({ length: laneCount }, (_, i) => ({ id: `lane-${i + 1}` })) },
    ends,
    outside,
  };
}

/** This function gives the hash of an input. The test compares it with the record, so a change of the generator shows. */
export function forwardHash(input: ForwardInput): string {
  return fnv1a32(canonicalJson(input)).toString(16).padStart(8, "0");
}
