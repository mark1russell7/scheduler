/**
 * The seeded queues of the plain ticks: queues with no loan, no reserve and no room to lend. The data are synthetic.
 *
 * A queue has jobs of the top level, nested jobs with true claims, dependencies, groups and sometimes a reservation rule.
 * The picks of these queues do not depend on the rules of the loans and the reserves.
 */
import { canonicalJson, fnv1a32, random } from "@mark1russell7/rigor-generators";
import type { TickResult } from "../src/index.ts";
import type { EndedJob, Job, RunningJob, SchedulerState } from "../src/model.ts";

/** The time of the tick of each queue, in milliseconds. A fixed time, so that no queue reads the clock. */
export const PLAIN_NOW = Date.parse("2099-01-05T12:00:00Z");

/** The seed of the queues of the record. A new seed needs a new record. */
export const PLAIN_SEED = 20_261_228;

/** The count of the queues of the record. */
export const PLAIN_CASES = 40;

/** The size of one generated queue. */
export interface PlainSize {
  readonly seed: number;
  /** The count of the waiting jobs of the top level. */
  readonly waiting: number;
  /** The count of the running jobs of the top level. */
  readonly running: number;
}

const MINUTE = 60_000;
const QUEUES = ["a", "b", "c"];
const KEYS = ["key/one", "key/two"];

/** This function gives the state of a generated queue. The same size gives the same state. */
export function plainState({ seed, waiting, running }: PlainSize): SchedulerState {
  const r = random(seed).fork("plain queue");
  const job = (id: string, extra: Partial<Job>): Job => ({
    id,
    queue: r.pick(QUEUES),
    size: r.int(1, 90) * MINUTE,
    needs: { mem: r.int(1, 4), ...(r.chance(0.5) ? { cpu: r.int(1, 2) } : {}) },
    deps: [],
    priority: r.pick([-200, 0, 1, 2]),
    affinity: r.chance(0.4) ? r.pick(KEYS) : null,
    since: PLAIN_NOW - r.int(0, 180) * MINUTE,
    ...(r.chance(0.3) ? { deadline: PLAIN_NOW + r.int(1, 48) * 60 * MINUTE } : {}),
    ...extra,
  });
  const runs: RunningJob[] = [];
  const queue: Job[] = [];
  const ended: EndedJob[] = Array.from({ length: 4 }, (_, k) => ({ id: `ended/${k}`, queue: r.pick(QUEUES), start: PLAIN_NOW - 90 * MINUTE, end: PLAIN_NOW - (k + 1) * MINUTE, done: true }));
  for (let k = 0; k < running; k += 1) {
    const start = PLAIN_NOW - r.int(1, 60) * MINUTE;
    const parent = job(`run/${k}`, { needs: { mem: r.int(1, 3) }, since: start });
    // A parent claims more than its needs, and its nested job stays in the claim.
    const nested = r.chance(0.4);
    const claim = (parent.needs["mem"] ?? 0) + r.int(0, 3);
    runs.push({ job: nested ? { ...parent, claim: { mem: claim } } : parent, start });
    if (nested) queue.push(job(`run/${k}/inside`, { parent: parent.id, queue: parent.queue, needs: { mem: r.int(1, claim) } }));
  }
  for (let k = 0; k < waiting; k += 1) {
    const deps = r.chance(0.2) ? [r.chance(0.7) || k === 0 ? `ended/${r.int(0, 3)}` : `job/${r.int(0, k - 1)}`] : [];
    const one = job(`job/${k}`, { deps });
    queue.push(r.chance(0.3) ? { ...one, claim: { ...one.needs, mem: (one.needs["mem"] ?? 0) + r.int(1, 4) } } : one);
  }
  if (r.chance(0.4)) queue.push(...["gang/0", "gang/1"].map((id) => job(id, { group: "gang", queue: "a" })));
  return {
    resources: [{ id: "mem", capacity: r.int(6, 24) }, { id: "cpu", capacity: r.int(2, 8) }],
    tree: { queues: QUEUES.map((id, k) => ({ id, share: 1 + k })), spill: "a" },
    waiting: queue,
    running: runs,
    ended,
    warm: r.chance(0.5) ? [r.pick(KEYS)] : [],
    seed: r.int(0, 2 ** 30),
    ticks: 0,
    ...(r.chance(0.4) ? { reservation: { afterMs: 60 * MINUTE } } : {}),
  };
}

/** This function gives the queue of the record with the number `index`. */
export function plainCase(index: number): SchedulerState {
  const r = random(PLAIN_SEED).fork(`case ${index}`);
  return plainState({ seed: r.int(0, 2 ** 30), waiting: r.int(1, 24), running: r.int(0, 6) });
}

/** The record of the picks of one policy. */
export interface PlainRecord {
  /** The count of the picks of all queues. */
  readonly picks: number;
  /** The hash of the picks and of the state after the tick, for each queue. */
  readonly hashes: string;
}

/** The content of the file of the record. */
export interface PlainGolden {
  readonly schema: "plain-tick-golden/1";
  /** The commit of the engine that made the record. */
  readonly engine: string;
  readonly seed: number;
  readonly policies: Readonly<Record<string, PlainRecord>>;
}

/**
 * This function gives the record of one policy over the queues of the record.
 *
 * @param tickOf - The tick of an engine under the policy, from a state.
 */
export function plainRecord(tickOf: (state: SchedulerState) => TickResult): PlainRecord {
  const results = Array.from({ length: PLAIN_CASES }, (_, index) => tickOf(plainCase(index)));
  return {
    picks: results.reduce((sum, { picks }) => sum + picks.length, 0),
    hashes: results.map((result) => fnv1a32(canonicalJson(result)).toString(16).padStart(8, "0")).join(" "),
  };
}
