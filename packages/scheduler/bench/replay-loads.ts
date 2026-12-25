/**
 * The replays of the speed gate. Each load is a list of facts that does not come from a pick, so two builds with other picks
 * replay the same load.
 *
 * - `lease-log`: the recorded logs of a lease broker, one after the other, with the policy `lease-queue`.
 * - `events-<policy>`: a seeded list of events for `replay` with a policy. New jobs come, the capacity grows and a tick runs.
 * - `history-short` and `history-long`: a seeded pick history for `multiqueueReplay`, with one start for each pick.
 * - `simulate-<policy>`: two runs of the simulator on a seeded plan of 400 jobs, with dependencies and a review.
 *
 * The gate needs 5 or more cases in a group. With fewer cases, the A/A arm gives no noise band, and the gate gives no read.
 */
import { random } from "@mark1russell7/rigor-generators";
import type { SchedulerEvent, SchedulerState } from "../src/index.ts";
import type { MultiqueueReplayInput } from "../src/multiqueue/index.ts";
import type { SimulationInput, SimulationJob } from "../src/simulate/index.ts";
import { LEASE_LOGS, logEvents, logState } from "../test/lease-log.ts";
import { LOAD_NOW, LOAD_SEED } from "./tick-loads.ts";

/** The names of the replays of the speed gate. */
export const REPLAYS = ["lease-log", "events-multiqueue", "events-fifo", "events-strict-priority", "history-short", "history-long", "simulate-multiqueue", "simulate-strict-priority"] as const;

/** The name of a replay of the speed gate. */
export type ReplayName = (typeof REPLAYS)[number];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const QUEUES = ["a", "b", "c", "d", "e"].map((id, k) => ({ id, share: 1 + (k % 3) }));
const KEYS = ["key/one", "key/two", "key/three", "key/four"];

/** The ticks of the event load. Each tick has 3 new jobs, and the capacity grows by 2. Thus the backlog grows too. */
const STEPS = 100;
const NEW_JOBS = 3;
const NEW_CAPACITY = 2;

/** The starts of the two histories. A history has 5 jobs for each 4 starts. */
const SHORT_STARTS = 80;
const LONG_STARTS = 320;
const HISTORY_WORKERS = 8;

/** This function gives the first state and the events of the event load. The same seed gives the same load. */
export function eventLoad(seed: number = LOAD_SEED): { readonly initial: SchedulerState; readonly events: readonly SchedulerEvent[] } {
  const r = random(seed).fork("replay events");
  const events = Array.from({ length: STEPS }, (_, step): SchedulerEvent[] => {
    const at = LOAD_NOW + step * MINUTE;
    const submits = Array.from({ length: NEW_JOBS }, (__, k): SchedulerEvent => ({
      type: "submit",
      at,
      job: { id: `job/${step}/${k}`, queue: r.pick(QUEUES).id, size: r.int(1, 120) * MINUTE, needs: { workers: 1 }, deps: [], priority: r.int(0, 4), affinity: r.chance(0.4) ? r.pick(KEYS) : null, since: at - r.int(0, 48) * HOUR },
    }));
    return [...submits, { type: "capacity", at, resource: "workers", capacity: (step + 1) * NEW_CAPACITY }, { type: "tick", at }];
  });
  const initial: SchedulerState = { resources: [{ id: "workers", capacity: 0 }], tree: { queues: QUEUES, spill: "a" }, waiting: [], running: [], ended: [], warm: KEYS.slice(0, 2), seed: 0, ticks: 0 };
  return { initial, events: events.flat() };
}

/** This function gives a pick history with a count of starts. The same count and seed give the same history. */
export function historyLoad(starts: number, seed: number = LOAD_SEED): MultiqueueReplayInput {
  const r = random(seed).fork(`replay history ${starts}`);
  return {
    queues: QUEUES,
    spill: "a",
    jobs: Array.from({ length: (starts * 5) / 4 }, (_, k) => {
      const from = LOAD_NOW + r.int(0, starts * 5) * MINUTE;
      return { ref: `job/${k}`, queue: r.pick(QUEUES).id, priority: r.int(0, 4), repo: r.chance(0.8) ? r.pick(KEYS) : null, open: [{ from, until: r.chance(0.2) ? from + r.int(1, 24) * HOUR : null, since: from - r.int(0, 24) * HOUR }], runMs: r.int(5, 240) * MINUTE };
    }),
    starts: Array.from({ length: starts }, (_, k) => ({ at: LOAD_NOW + k * 7 * MINUTE, worker: `worker/${r.int(0, HISTORY_WORKERS - 1)}` })),
    agingMs: 24 * HOUR,
    servedMs: 24 * HOUR,
    overdue: [{ maxPriority: 1, afterMs: 12 * HOUR }],
  };
}

/** The jobs of the plan of the simulator, and its runs. */
const PLAN_JOBS = 400;
const PLAN_RUNS = 2;

/** This function gives the seeded plan of the simulator load. The policy has no effect on the plan. */
export function simulationLoad(kind: string, seed: number = LOAD_SEED): SimulationInput {
  const r = random(seed).fork("simulation load");
  return {
    jobs: Array.from({ length: PLAN_JOBS }, (_, k): SimulationJob => ({
      id: `job/${k}`,
      size: r.pick(["S", "M", "L"]),
      queue: r.pick(QUEUES).id,
      priority: r.int(0, 4),
      value: r.int(1, 9),
      ...(k > 0 && r.chance(0.2) ? { deps: [`job/${r.int(0, k - 1)}`] } : {}),
    })),
    sizes: { S: { median: 0.25, spread: 0.5 }, M: { median: 0.5, spread: 0.5 }, L: { median: 1, spread: 0.5 } },
    tree: { queues: QUEUES, spill: "a" },
    workers: 4,
    review: { delay: { median: 0.1, spread: 0.3 }, fixChance: 0.2, fixDelay: { median: 0.2, spread: 0.3 } },
    horizonDays: 30,
    policy: { kind },
    runs: PLAN_RUNS,
    seed: LOAD_SEED,
    worthOf: [],
    keepRuns: true,
  };
}

/** The functions of one build. A speed gate gives the functions of each arm. */
export interface ReplayEngine {
  readonly replay: typeof import("../src/index.ts").replay;
  readonly multiqueueReplay: typeof import("../src/multiqueue/index.ts").multiqueueReplay;
  readonly simulate: typeof import("../src/simulate/index.ts").simulate;
}

/**
 * This function gives one replay of the speed gate as a function with no input. Each call does the full replay and gives the ids of the picks.
 *
 * @throws RangeError when the name is not in the list `REPLAYS`
 */
export function replayWork(name: string, engine: ReplayEngine): () => string[] {
  switch (name) {
    case "lease-log": {
      const logs = LEASE_LOGS.map((log) => ({ initial: logState(log), events: logEvents(log) }));
      return () => logs.flatMap(({ initial, events }) => engine.replay(initial, { kind: "lease-queue" }, events).picks.map((pick) => pick.job));
    }
    case "events-multiqueue":
    case "events-fifo":
    case "events-strict-priority": {
      const { initial, events } = eventLoad();
      const kind = name.slice("events-".length);
      return () => engine.replay(initial, { kind }, events).picks.map((pick) => pick.job);
    }
    case "history-short":
    case "history-long": {
      const input = historyLoad(name === "history-short" ? SHORT_STARTS : LONG_STARTS);
      return () => engine.multiqueueReplay(input).picks.map((pick) => pick.ref);
    }
    case "simulate-multiqueue":
    case "simulate-strict-priority": {
      const input = simulationLoad(name.slice("simulate-".length));
      // The jobs of each run in the order of their starts.
      const started = (starts: Readonly<Record<string, number | null>>): string[] =>
        Object.entries(starts)
          .filter((item): item is [string, number] => item[1] !== null)
          .sort((a, b) => a[1] - b[1])
          .map(([id]) => id);
      return () => (engine.simulate(input).runs ?? []).flatMap((run) => started(run.starts));
    }
    default:
      throw new RangeError(`The replay ${name} is not a replay of the gate.`);
  }
}
