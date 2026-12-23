/**
 * The recorded logs of a lease broker, as events of the replay. The file `lease-log.json` has the logs.
 *
 * Each log comes from a run of the broker of `mark1russell7/headroom` on a counted room, with the default times of the broker.
 * The first log has the requests of the recorded hour of `lease-history.json`. The other logs have seeded requests.
 * In the last log, no end of a running job frees the room of the first job, so its hold has no start.
 * Each time is in seconds from the start of the log. The ids are neutral.
 */
import { readFileSync } from "node:fs";
import type { Job, SchedulerEvent, SchedulerState } from "../src/index.ts";

/** One request of a log. An estimate of `null` tells that the broker did not know the length of the job. */
export type LeaseRequestRow = readonly [id: string, priority: number, needs: Readonly<Record<string, number>>, estimate: number | null, parent: string | null];

/** One log: the capacities, the requests, the steps and the grants. */
export interface LeaseLog {
  readonly name: string;
  readonly capacity: Readonly<Record<string, number>>;
  readonly requests: readonly LeaseRequestRow[];
  /** The seconds between two ticks with no fact. The broker did a tick at each multiple of this time, and after each step. */
  readonly every: number;
  /** The time of the last tick. */
  readonly end: number;
  /** The steps of the log: the jobs that ended and the jobs that came at a time. */
  readonly steps: readonly (readonly [at: number, ended: readonly string[], came: readonly string[]])[];
  /** The grants of the broker, in their order. */
  readonly grants: readonly (readonly [at: number, id: string])[];
}

/** The content of the file of the logs. */
interface LeaseLogs {
  readonly schema: "lease-log/1";
  /** The commit of the broker that made the logs. */
  readonly broker: string;
  readonly logs: readonly LeaseLog[];
}

/** The time of the second 0 of each log. */
export const LOG_START = Date.parse("2099-01-05T12:00:00Z");

/** The size of a job of an unknown length: the default of the param `unknownMs`. */
const UNKNOWN = 365 * 86_400_000;

/** The logs, in the order of the file. */
export const LEASE_LOGS: readonly LeaseLog[] = (JSON.parse(readFileSync(new URL("./lease-log.json", import.meta.url), "utf8")) as LeaseLogs).logs;

/** This function gives the first state of a log: its resources and one queue, with no job. */
export function logState(log: LeaseLog): SchedulerState {
  return {
    resources: Object.entries(log.capacity).map(([id, capacity]) => ({ id, capacity })),
    tree: { queues: [{ id: "leases", share: 1 }], spill: null },
    waiting: [],
    running: [],
    ended: [],
    warm: [],
    seed: 0,
    ticks: 0,
  };
}

/** This function gives the events of a log. Each time has its ends, its submits and one tick. */
export function logEvents(log: LeaseLog): SchedulerEvent[] {
  const requests = new Map(log.requests.map((request) => [request[0], request]));
  const steps = new Map(log.steps.map((step) => [step[0], step]));
  const idle = Array.from({ length: Math.floor(log.end / log.every) + 1 }, (_, index) => index * log.every);
  const seconds = [...new Set([...steps.keys(), ...idle])].sort((a, b) => a - b);
  return seconds.flatMap((second): SchedulerEvent[] => {
    const [, ended, came] = steps.get(second) ?? [second, [], []];
    const at = LOG_START + second * 1000;
    const submit = (id: string): SchedulerEvent => {
      const request = requests.get(id);
      if (request === undefined) throw new Error(`The log ${log.name} has no request ${id}.`);
      const [, priority, needs, estimate, parent] = request;
      const job: Job = { id, queue: "leases", size: estimate === null ? UNKNOWN : estimate * 1000, needs, deps: [], priority, affinity: null, since: at, ...(parent === null ? {} : { parent }) };
      return { type: "submit", at, job };
    };
    return [...ended.map((job): SchedulerEvent => ({ type: "end", at, job })), ...came.map(submit), { type: "tick", at }];
  });
}
