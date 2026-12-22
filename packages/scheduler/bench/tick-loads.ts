/**
 * The seeded loads of the tick bench. A load is a state with a given count of ready jobs. The data are synthetic.
 *
 * Each load has queues with shares, running and ended jobs and two resources. Its jobs have priorities, deadlines and
 * affinity keys. Each load also has a reservation rule. The free amounts hold only some of the ready jobs.
 * Thus a tick starts some jobs and holds the other jobs, at each count of ready jobs.
 */
import { random } from "@mark1russell7/rigor-generators";
import type { EndedJob, Job, RunningJob, SchedulerState } from "../src/index.ts";

/** The counts of ready jobs of the bench. */
export const RUNGS: readonly number[] = [10, 100, 1000, 10_000];

/** The time of the tick of each load, in milliseconds. A fixed time, so that no load reads the clock. */
export const LOAD_NOW = Date.parse("2099-01-05T12:00:00Z");

/** The seed of the loads. A new seed gives other loads, so it needs new limits. */
export const LOAD_SEED = 20_261_220;

const HOUR = 3_600_000;
const QUEUES = ["a", "b", "c", "d", "e"];
const KEYS = ["key/one", "key/two", "key/three", "key/four"];
const RUNNING = 8;
const ENDED = 40;

/**
 * This function gives the load with `ready` ready jobs. The same count and seed give the same state.
 *
 * @param ready - The count of the waiting jobs. Each dependency of each job is complete.
 * @param seed - The seed of the load.
 */
export function tickLoad(ready: number, seed: number = LOAD_SEED): SchedulerState {
  const r = random(seed).fork(`load ${ready}`);
  const job = (id: string, since: number, deps: readonly string[]): Job => ({
    id,
    queue: r.pick(QUEUES),
    size: r.int(1, 120) * 60_000,
    needs: { workers: r.pick([1, 1, 1, 2, 4]), memory: r.int(1, 8) * 512 },
    deps,
    priority: r.int(0, 4),
    affinity: r.chance(0.4) ? r.pick(KEYS) : null,
    since,
    deadline: r.chance(0.5) ? LOAD_NOW + r.int(1, 72) * HOUR : undefined,
  });
  const ended: EndedJob[] = Array.from({ length: ENDED }, (_, k) => {
    const end = LOAD_NOW - (ENDED - k) * 600_000;
    return { id: `ended/${k}`, queue: r.pick(QUEUES), start: end - r.int(1, 60) * 60_000, end, done: true };
  });
  const running: RunningJob[] = Array.from({ length: RUNNING }, (_, k) => {
    const start = LOAD_NOW - r.int(1, 60) * 60_000;
    return { job: job(`run/${k}`, start, []), start };
  });
  const waiting = Array.from({ length: ready }, (_, k) =>
    job(`job/${k}`, LOAD_NOW - r.int(0, 96) * HOUR - r.int(0, 3600) * 1000, r.chance(0.3) ? [`ended/${r.int(0, ENDED - 1)}`] : []),
  );
  return {
    resources: [
      { id: "workers", capacity: 32 },
      { id: "memory", capacity: 96 * 1024 },
    ],
    tree: { queues: QUEUES.map((id, k) => ({ id, share: 1 + (k % 3) })), spill: "a" },
    waiting,
    running,
    ended,
    warm: KEYS.filter(() => r.chance(0.5)),
    seed: r.int(0, 2 ** 30),
    ticks: 0,
    reservation: { afterMs: 90 * HOUR },
  };
}
